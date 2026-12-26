// What the app's page does with the pages of v1. Failures give counts and names, and print no source.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createShell} from '../../web/engine-shell.js'
import {appPages, keyForm, openSetup, peopleAgents} from '../../web/app-products.js'
import {ownerScreens, parsePage} from '../../web/routes.js'
import {fakeDocument, flush} from './dom.js'

const html = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8')
const app = readFileSync(new URL('../../web/app.js', import.meta.url), 'utf8')
const count = (text, part) => text.split(part).length - 1
// One function of app.js.
const body = start => app.split(start)[1].split('\n}\n')[0]

const pages = appPages({icon: () => '', modelPicker: () => ({})})

function shellAt(providers = 'v1') {
  const document = fakeDocument()
  const state = {engine: {contract: 1, classes: {providers}}}
  const shell = createShell({
    surface: 'app',
    send: async () => ({}),
    today: async () => ({}),
    state: () => state,
    go: () => {},
    toast: () => {},
    modal: () => () => {},
    scope: () => 'one',
    online: () => true,
    document
  })
  return {document, shell, host: document.createElement('div')}
}

// A page that records what the shell does with it.
function recorded() {
  const calls = []
  const page = {
    class: 'providers',
    load: async () => {
      calls.push('load')
      return {
        mount: () => {
          calls.push('mount')
          return {update: () => calls.push('update'), park: () => calls.push('park'), dispose: () => {}}
        }
      }
    }
  }
  return {calls, page}
}

test('Settings is one page of five sections, and every setting of the old dialogs has its row there', () => {
  const settings = html.slice(html.indexOf('id="settings-index"'), html.indexOf('id="found-devices"'))
  const headings = [...settings.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map(found => found[1])
  assert.deepEqual(
    headings.filter(name => name !== 'Sign-in methods'),
    ['You', 'AI', 'Devices', 'Clipboard', 'Data']
  )
  for (const id of ['name-value', 'clip-form', 'privacy-status'])
    assert.equal(count(settings, 'id="' + id + '"'), 1, id)
  assert.equal(count(app, "api('edit',{kind:'profile',name})"), 1)
})

test("Luma intelligence holds today's connections form: every value set before reads the same after, with the class at today and at v1", async () => {
  // At today: today's dialog is drawn and the same form of model-settings.js is added under it.
  const entry = body('function openSetupEntry(){')
  assert.equal(count(entry, 'connectionsForm(!configurable)'), 1)
  assert.equal(count(body('function connectionsForm(alone){'), 'modelPicker({root:'), 1)
  // At v1: the new page takes its place, and asks the app for that form (tests/pages/provider-settings.test.js).
  const at = shellAt()
  const {calls, page} = recorded()
  assert.equal(openSetup(at.shell, page, at), true)
  await flush()
  assert.deepEqual(calls, ['load', 'mount'])
})

test('someone who may not set up the machine agents still reaches the connections form', () => {
  const entry = body('function openSetupEntry(){')
  assert.equal(count(entry, 'const configurable=ownerRow({})'), 1)
  assert.equal(count(entry, 'configurable && products?.openSetup('), 1)
  assert.equal(count(body('function connectionsForm(alone){'), "if(alone) modal('Luma intelligence',"), 1)
})

test('every old command, route and luma://open link lands on the entry that owns it now', () => {
  for (const [path, screen] of [
    ['/settings', 'settings'],
    ['/settings/account', 'account'],
    ['/usage', 'usage']
  ]) {
    assert.equal(parsePage(path)?.screen, screen)
    assert.ok(ownerScreens.includes(screen))
  }
  // The command of Chat and profile opens it, and its card of Luma intelligence leads to that page.
  assert.equal(count(app, "case 'preferences':"), 1)
  assert.equal(count(app, "if(action==='agent-setup') return openSetupEntry()"), 1)
  assert.equal(count(app, "agent.command('agent-setup').catch"), 0)
})

test('class at v1: Usage and Luma intelligence are the new pages', async () => {
  assert.equal(pages.usage.class, 'providers')
  assert.equal(pages['agent-setup'].class, 'providers')
  // The usage page draws its chart through an address that only a server resolves, so it is named, not run.
  assert.ok(String(pages.usage.load).includes("import('./usage-page.js')"))
  assert.equal(typeof (await pages['agent-setup'].load()).mount, 'function')
  assert.equal(count(app, 'Object.assign(pages,products.appPages({icon,modelPicker}))'), 1)
})

test('the app loads nothing of the new pages before the state has an engine', () => {
  assert.equal(count(app, "from './app-products.js'"), 0)
  assert.equal(count(body('async function loadEngine(){'), "import('./app-products.js')"), 1)
})

test('a second press of Luma intelligence opens it again, and the focus stays where the person was', async () => {
  const at = shellAt()
  const {calls, page} = recorded()
  const button = at.document.createElement('button')
  at.document.body.append(button)
  button.focus()
  openSetup(at.shell, page, at)
  await flush()
  openSetup(at.shell, page, at)
  await flush()
  assert.deepEqual(calls, ['load', 'mount', 'park', 'update'])
  assert.equal(at.document.activeElement, button)
})

test('an owner and a member each see the entries they had', () => {
  const settings = html.slice(html.indexOf('id="settings-index"'), html.indexOf('</footer>'))
  const entries = [...settings.matchAll(/data-do="([\w-]+)"/g)].map(found => found[1])
  assert.deepEqual(entries, [
    'edit-name',
    'show-character',
    'refresh-methods',
    'cloud-info',
    'agent-setup',
    'pair',
    'pool',
    'install',
    'mac-permissions',
    'dest-edit',
    'storage',
    'activity',
    'clear-history'
  ])
})

test('with agents in the state a machine page mounts connected-agents and parks it when it is left, and with notes at v1 the page of notes loads note-page.js. Without them neither file is requested', () => {
  const calls = []
  const shell = {
    mount: (name, host, load, seed) => calls.push(['mount', name, host, String(load), seed]),
    park: name => calls.push(['park', name])
  }
  const element = {}
  const engine = {agents: {}}
  peopleAgents(shell, {view: 'pool', engine, element, machine: 'mac'})
  assert.deepEqual(calls[0][4], {machine: 'mac', main: true})
  assert.equal(calls[0][0], 'mount')
  assert.deepEqual(calls[0].slice(1, 3), ['connected-agents', element])
  assert.ok(calls[0][3].includes("import('./connected-agents.js')"))
  for (const left of [
    {view: 'chat', engine, element},
    {view: 'pool', engine: {}, element},
    {view: 'pool', engine: undefined, element},
    {view: 'pool', engine, element: null}
  ]) {
    calls.length = 0
    peopleAgents(shell, left)
    assert.deepEqual(calls, [['park', 'connected-agents']])
  }
  // The shell mounts a page of pages only where its class is at v1.
  assert.equal(pages.notes.class, 'notes')
  assert.ok(String(pages.notes.load).includes("'./note-page.js'"))
})

test("Add or change keys opens today's form in Luma intelligence, with the icons of the app", async () => {
  const given = []
  const icon = () => 'icon'
  const form = await keyForm(options => (given.push(options), 'picker'), icon)()
  assert.equal(form.modelPicker({root: 'root'}), 'picker')
  assert.deepEqual(given, [{root: 'root', icon}])
})

// A disabled button loses the focus, and a dialog gives it back to what had it when it opened.
test('the entries that open a dialog are not disabled by their press, so the focus comes back to them', () => {
  assert.equal(count(app, "'pause-turn','agent-setup','preferences'].includes(action)"), 1)
})
