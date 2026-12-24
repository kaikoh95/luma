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
// The markup of one section of the page, and of one function of app.js.
const section = id => html.split(`<section id="${id}"`)[1].split('</section>\n        <')[0]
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

test('Account has no Chat and profile card. The dialog Chat settings holds the character toggle and local history, with no model picker and no Intelligence card. The name is edited in Account', () => {
  assert.equal(count(html, 'Chat and profile'), 0)
  assert.equal(count(section('workspace-account'), 'data-do="preferences"'), 0)
  assert.equal(count(section('workspace-account'), 'id="profile-name"'), 1)
  const dialog = body('function preferences(){')
  assert.equal(count(dialog, "modal('Chat settings'"), 1)
  assert.equal(count(dialog, 'id="character"'), 1)
  assert.equal(count(dialog, 'clear-history'), 1)
  for (const gone of [
    'model-settings',
    'modelPicker',
    'settingsEntry',
    'id="name"',
    'mac-permissions',
    'clip-settings'
  ])
    assert.equal(count(dialog, gone), 0, gone)
})

test('the entry of Luma intelligence in Settings carries the status text, and no other place does', () => {
  const entry = section('settings-index')
    .split('<button')
    .find(part => part.includes('data-do="agent-setup"'))
  assert.equal(count(entry ?? '', 'id="privacy"'), 1)
  assert.equal(count(entry ?? '', 'id="privacy-status"'), 1)
  assert.equal(count(html, 'id="privacy"'), 1)
  assert.equal(count(html, 'id="privacy-status"'), 1)
})

test("Luma intelligence holds today's connections form: every value set before reads the same after, with the class at today and at v1", async () => {
  // At today: today's dialog is drawn and the same form of model-settings.js is added under it.
  const entry = body('function openSetupEntry(){')
  assert.equal(count(entry, "agent.command('agent-setup')"), 1)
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
  assert.equal(count(entry, "const configurable=agent.settingsEntry()!==''"), 1)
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
  // The old command of Chat and profile opens Chat settings, and from today's intelligence dialog its link
  // goes to the form that moved there.
  assert.equal(count(app, "case 'preferences':"), 1)
  assert.equal(count(app, "if(dialog.open && $('#agent-config')) return showConnections()"), 1)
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

test('with the class at today the new page of Luma intelligence is not loaded', async () => {
  const at = shellAt('today')
  const {calls, page} = recorded()
  assert.equal(openSetup(at.shell, page, at), false)
  await flush()
  assert.deepEqual(calls, [])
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
  const entries = [...section('settings-index').matchAll(/data-do="([\w-]+)"/g)].map(found => found[1])
  assert.deepEqual(entries, [
    'account-page',
    'activity',
    'install',
    'agent-setup',
    'preferences',
    'clip-settings',
    'mac-permissions'
  ])
})

test('with agents in the state the People page mounts connected-agents and parks it when it is left, and with notes at v1 the page of notes loads note-page.js. Without them neither file is requested', () => {
  const calls = []
  const shell = {
    mount: (name, host, load) => calls.push(['mount', name, host, String(load)]),
    park: name => calls.push(['park', name])
  }
  const element = {}
  const engine = {agents: {}}
  peopleAgents(shell, {view: 'pool', engine, element})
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

test('the name in Account is saved alone, by Enter as by its button', () => {
  const account = section('workspace-account')
  assert.equal(count(account, '<form id="account-name"'), 1)
  assert.equal(count(account, 'type="submit"'), 1)
  assert.equal(count(body('async function saveName(event){'), "api('edit',{kind:'profile',name})"), 1)
})

// A disabled button loses the focus, and a dialog gives it back to what had it when it opened.
test('the entries that open a dialog are not disabled by their press, so the focus comes back to them', () => {
  assert.equal(count(app, "'pause-turn','agent-setup','preferences'].includes(action)"), 1)
})
