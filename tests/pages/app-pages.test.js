// The app mounts the v1 pages and nothing else.
import assert from 'node:assert/strict'
import {existsSync, readFileSync} from 'node:fs'
import {test} from 'node:test'
import {appChats, chatPages} from '../../web/app-chats.js'
import {appPages} from '../../web/app-products.js'
import {entryPages} from '../../web/page-entries.js'
import {enginePages, overlays, ownerScreens, pageOf} from '../../web/routes.js'
import {sources} from '../../scripts/configure-portal.js'

// s6-old-web: the app opens the v1 pages alone.
const file = path => new URL('../../' + path, import.meta.url)
const source = path => readFileSync(file(path), 'utf8')
const app = source('web/app.js')
const count = (text, part) => text.split(part).length - 1
const flush = () => new Promise(resolve => setImmediate(resolve))
const registry = {...appPages({icon: () => '', modelPicker: () => ({})}), ...entryPages(), ...chatPages()}

test('every route, luma://open address and numbered shortcut of the design opens one v1 page that exists', () => {
  // The screens that are no product of the engine. The page of the isolated browser lands on the desktops.
  const own = [
    'home',
    'overview',
    'pool',
    'activity',
    'advanced',
    'desktops',
    'beams',
    'account',
    'settings',
    'install'
  ]
  const sidebar = source('web/sidebar.js').split('const shortcutPages=')[1].split('\n')[0]
  const numbered = [...sidebar.matchAll(/'([a-z]+)'/g)].map(found => found[1])
  assert.equal(numbered.length, 9)
  for (const screen of [...ownerScreens, ...numbered]) {
    if (overlays.includes(screen)) continue
    const landed = screen === 'browsers' ? 'desktops' : screen
    assert.equal(enginePages.includes(landed) !== own.includes(landed), true, screen)
    if (enginePages.includes(landed)) assert.ok(registry[landed], screen)
  }
  assert.equal(count(app, "if(next==='browsers') next='desktops'"), 1)
  for (const name of enginePages) {
    const address = /import\([^']*'\.\/([a-z-]+\.js)'/.exec(String(registry[name].load))?.[1]
    if (address) assert.ok(existsSync(file('web/' + address)), name)
  }
  for (const gone of [
    'agent.js',
    'schedules-page',
    'note-editor.js',
    'note-library.js',
    'universe-page.js',
    'usage-chart-page'
  ])
    assert.equal(count(app, gone), 0, gone)
})

test('an engine in fault shows its sentence and draws no empty product', () => {
  for (const name of enginePages) {
    assert.equal(pageOf(name, {contract: 1, fault: 'host_failed'}, registry), 'stopped', name)
    assert.equal(pageOf(name, undefined, registry), 'stopped', name)
    assert.equal(pageOf(name, {contract: 1}, registry), registry[name], name)
  }
  assert.equal(pageOf('pool', undefined, registry), null)
  assert.equal(count(app, "if(page==='stopped'){"), 1)
  assert.equal(count(app, 'note.textContent=stoppedSentence'), 1)
})

test('the readers of old recordings and chats in a browser are loaded and find them', () => {
  assert.equal(count(app, 'list:()=>JSON.parse(localChats())'), 1)
  assert.equal(count(app, "const localChats=()=>localStorage.getItem('chats')||'[]'"), 1)
  assert.equal(count(app, 'chats?.stood()'), 1)
  for (const reader of ["load('./take-journal.js')", "load('./note-recorder.js')"])
    assert.equal(count(source('web/note-page.js'), reader), 1, reader)
})

test('every page that verify-installers.py asks for is there', () => {
  const list = source('scripts/verify-installers.py').split('for(const file of [')[1].split(']')[0]
  const asked = [...list.matchAll(/'(\/[^']*)'/g)].map(found => found[1])
  assert.ok(asked.length > 20)
  const routes = ['/health', '/', '/setup', '/install']
  for (const path of asked) if (!routes.includes(path)) assert.ok(existsSync(file('web' + path)), path)
})

test('every file that configure-portal.js names exists and still holds the text that it replaces', () => {
  for (const path of sources) {
    const text = source(path)
    assert.ok(text.includes('luma.kaikoh.io') || /github\.com\/[\w-]+\/luma/.test(text), path)
  }
})

test('the launcher says Your turn while a card of its chat waits, and Working while a turn runs', async () => {
  const turns = []
  let listen,
    changes = 0
  const store = {chat: () => ({turns}), on: fn => ((listen = fn), () => {})}
  const session = {retain: () => session, release() {}, newChat: () => 'new', store}
  const chats = appChats({
    shell: {scope: () => 'one'},
    on: () => true,
    navigate: () => {},
    storage: {getItem: () => null, setItem: () => {}},
    list: () => [],
    page: async () => ({chatSession: () => session}),
    popupOf: async () => ({chatPopup: () => ({dispose() {}})})
  })
  const held = {panel: {children: []}, frame: {}, keep: [], changed: () => changes++}
  chats.popup({...held, open: true})
  await flush()
  const say = state => {
    turns.splice(0, turns.length, {turn: {state}})
    listen()
    return chats.mood()
  }
  assert.equal(say('running'), 'working')
  // Closed, the popup still follows the chat until it is at rest.
  chats.popup({...held, open: false})
  assert.equal(say('waiting'), 'waiting')
  assert.equal(say('done'), 'idle')
  assert.equal(changes, 3)
})

test('popup and page of one chat show one draft', async () => {
  const used = []
  const session = {retain: () => session, release() {}, newChat: () => 'new', store: {}}
  const shell = {scope: () => 'one'}
  const chats = appChats({
    shell,
    on: () => true,
    navigate: () => {},
    storage: {getItem: () => null, setItem: () => {}},
    list: () => [],
    page: async () => ({chatSession: (given, outbox) => (used.push(outbox), session)}),
    popupOf: async () => ({chatPopup: (frame, options) => (used.push(options.chat), {dispose() {}})})
  })
  chats.open('c1')
  chats.popup({panel: {children: []}, frame: {}, keep: [], open: true})
  await flush()
  // One outbox and one chat: the draft is kept there, and the popup holds no other.
  assert.deepEqual(used, [chats.seed('chat')?.outbox, 'c1'])
  assert.equal(count(source('web/conductor.js'), 'chatDraft'), 0)
})
