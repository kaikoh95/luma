// Change coordinator has one entry, a review and a red last step. Failures give counts and names, and print no source.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {createShell} from '../../web/engine-shell.js'
import {fakeDocument, flush} from './dom.js'

const web = name => new URL(`../../web/${name}`, import.meta.url)
const site = name => new URL(`../../site/public/${name}`, import.meta.url)
// The key of the Mac app reads the address of the page when it loads, so a stand-in is served in its place.
const served = {
  '/host-plan.js': web('host-plan.js').href,
  './local-key.js': 'data:text/javascript,export const go=()=>{}'
}
// The three pages of part 5h are built by other pieces. Each stand-in says that it was loaded and what it was given.
for (const name of ['universe-list', 'clip-page', 'storage'])
  served[`./${name}.js`] =
    `data:text/javascript,globalThis.loadedPages.push('${name}');` +
    `export const mount=(host,shell,seed)=>(globalThis.mountedPages.push(['${name}',seed]),` +
    '{update(){},park(){},dispose(){}})'
registerHooks({resolve: (specifier, context, next) => next(served[specifier] ?? specifier, context)})
const {hostMove, reviewLines} = await import('../../web/host-move.js')
const {connectionControls} = await import('../../web/links.js')
const {entryPages, entrySeed, universeGo, deviceTakes} = await import('../../web/page-entries.js')

const text = url => readFileSync(url, 'utf8')
const count = (all, part) => all.split(part).length - 1
const app = text(web('app.js'))
const workspace = text(site('workspace.js'))
const page = text(site('workspace.html'))
const start = text(site('site.js'))
// The body of one function of a script.
const body = (script, head) => script.split(head)[1].split('\n}\n')[0]

// The dialog on a page of its own. Each press is recorded, and nothing else can leave it.
function opened(options = {}) {
  const document = fakeDocument({markup: true})
  Object.assign(globalThis, {
    document,
    Option: function (label, value) {
      return Object.assign(document.createElement('option'), {text: label, value})
    }
  })
  const host = document.createElement('div')
  document.body.append(host)
  const calls = []
  const panel = hostMove(host, {
    current: 'Desk',
    machines: [],
    portalOrigin: 'https://portal.example',
    local: true,
    close: () => calls.push('close'),
    status: async () => (calls.push('status'), {ready: true, checks: []}),
    ...options
  })
  const one = selector => host.querySelector(selector)
  // What a person sees: a node that is hidden, or stands in one that is, does not count.
  const shown = selector => host.querySelectorAll(selector).filter(node => !node.closest('[hidden]'))
  // The destination as the owner types it.
  const name = value => {
    one('.hm-custom').value = value
    one('.hm-custom').oninput()
  }
  return {document, host, calls, panel, one, shown, name}
}

const consequences = [
  /offline until the new computer starts/,
  /Only one copy may ever run/,
  /recordings, workflows, Universes, people and settings move with it/,
  /Unsaved drafts and unattached recordings stay/,
  /old computer stops/,
  /pairs once more/,
  /Agent connections stay suspended until you grant/,
  /Hosted agent connections need a new sign-in/,
  /waits for a press has to be closed first/
]

test('reviewLines(plan), a pure export of web/host-move.js, gives one line for each consequence of the review, with and without an agent connection', () => {
  const without = reviewLines({agents: false}),
    withAgents = reviewLines({agents: true})
  assert.equal(without.length, 7)
  assert.equal(withAgents.length, 9)
  assert.equal(new Set(withAgents).size, 9)
  for (const [at, consequence] of consequences.entries())
    assert.equal(withAgents.filter(line => consequence.test(line)).length, 1, `consequence ${at}`)
  // Without a connection the two lines on agents are left out and the rest stands as it is.
  assert.deepEqual(
    withAgents.filter(line => !/[Aa]gent connections/.test(line)),
    without
  )
  assert.deepEqual(reviewLines(), without)
  assert.deepEqual(reviewLines({agents: true}), withAgents)
})

test('one entry in the whole page of each surface, by its role and name, and none beside Resource settings', () => {
  // The app: the entry is drawn by connectionControls after the Connections of the People panel.
  const document = fakeDocument({markup: true})
  const controls = connectionControls({canMove: () => true, state: () => ({})})
  const host = document.createElement('div')
  host.innerHTML = controls.moveEntry()
  const buttons = host.querySelectorAll('button')
  assert.equal(buttons.length, 1)
  assert.equal(buttons[0].textContent.trim(), 'Change coordinator')
  assert.equal(buttons[0].dataset.do, 'link-move')
  assert.equal(buttons[0].getAttribute('aria-haspopup'), 'dialog')
  assert.equal(count(app, 'people.render()+connections.moveEntry()'), 1)
  assert.equal(count(app, 'moveEntry('), 1)
  // No other way: the overview beside Resource settings has none, and no markup of the app names it.
  for (const file of ['pool.js', 'index.html', 'accounts.js', 'constellation.js'])
    assert.equal(count(text(web(file)), 'Change coordinator'), 0, file)
  assert.equal(count(text(web('pool.js')), 'pool-move'), 0)
  assert.equal(count(app, 'pool-move'), 0)
  assert.equal(count(text(web('links.js')), '>Change coordinator</button>'), 1)

  // The portal: one button, the last thing of the page Constellation, after the accounts and their Connections.
  assert.equal(count(page, 'Change coordinator'), 1)
  assert.equal(count(page, 'id="move-coordinator"'), 1)
  const machines = page.split('data-page="machines"')[1].split('</section>')[0]
  assert.ok(machines.indexOf('id="accounts"') > 0)
  assert.ok(machines.indexOf('id="move-coordinator"') > machines.indexOf('id="account-details"'))
  assert.equal(count(machines.split('id="move-coordinator"')[1], '<button'), 0)
  assert.equal(count(page, 'move-portal'), 0)
  assert.equal(count(page, 'Move self-hosted portal'), 0)
  assert.equal(count(workspace, 'move-portal'), 0)
})

test('the review names: the Constellation is offline until the new computer starts, only one copy may ever run, local Universes go along, unsaved drafts and unattached recordings stay behind, the old computer stops, each phone and computer pairs once more, agent connections stay suspended until the owner grants again, hosted ones need a new sign-in, what waits for a press has to be closed first. Cancel at each place changes nothing', () => {
  const first = opened({agents: true})
  const lines = first.shown('.hm-review li').map(node => node.textContent)
  assert.deepEqual(lines, reviewLines({agents: true}))
  for (const [at, consequence] of consequences.entries())
    assert.equal(lines.filter(line => consequence.test(line)).length, 1, `consequence ${at}`)
  // Before the last step no plan, no prompt and no readiness check stands in the dialog.
  assert.equal(first.shown('.hm-steps li').length, 0)
  assert.equal(first.shown('.hm-readiness').length, 0)
  assert.equal(first.shown('.hm-all').length, 0)
  assert.equal(first.shown('.hm-confirm').length, 0)
  first.one('.hm-cancel').click()
  assert.deepEqual(first.calls, ['close'])

  const second = opened({agents: true})
  second.one('.hm-continue').click()
  assert.equal(second.shown('.hm-confirm').length, 1)
  assert.equal(second.shown('.hm-steps li').length, 0)
  assert.equal(second.shown('.hm-readiness').length, 0)
  second.one('.hm-cancel').click()
  assert.deepEqual(second.calls, ['close'])

  // Without a connection the review has the seven lines alone.
  assert.equal(opened().shown('.hm-review li').length, 7)
  // After the red button the move itself stands: the code of the new computer, a folder, and no prompt.
  const third = opened({call: async () => ({ok: true})})
  third.one('.hm-continue').click()
  third.one('.hm-confirm').click()
  assert.equal(third.shown('.hm-code').length, 1)
  assert.equal(third.shown('.hm-go').length, 1)
  assert.equal(third.shown('.hm-steps li').length, 0)
  assert.equal(third.shown('.hm-review').length, 0)
  assert.equal(third.shown('.hm-cancel').length, 0)
  assert.deepEqual(third.calls, [])
})

test('the last button is red, is not the one with focus, and names the destination. Keyboard, touch, 320 px, focus back to the entry', () => {
  const dialog = opened()
  dialog.name('Studio')
  dialog.one('.hm-continue').click()
  const last = dialog.one('.hm-confirm')
  assert.equal(last.tag, 'button')
  assert.equal(last.textContent, 'Change coordinator to Studio')
  assert.equal(dialog.one('.hm-question').textContent, 'Change coordinator to Studio?')
  assert.equal(dialog.document.activeElement, dialog.one('.hm-cancel'))
  assert.notEqual(dialog.document.activeElement, last)
  // The destination is chosen in the review alone, so the button cannot name another one than the plan.
  assert.equal(dialog.shown('.hm-target').length, 0)
  // Without a name the button still says where the coordinator goes.
  const unnamed = opened()
  unnamed.one('.hm-continue').click()
  assert.equal(unnamed.one('.hm-confirm').textContent, 'Change coordinator to another computer')

  // Red, by the one rule of the dialog's own style and by no colour from the script.
  const style = text(web('host-move.css'))
  assert.equal(count(style, '\n.host-move button.hm-confirm{background:'), 1)
  assert.equal(count(text(web('host-move.js')), '.style.'), 0)
  // The focus goes back to the entry when the dialog closes, on both surfaces.
  assert.equal(count(body(app, 'async function openHostMove(){'), "$('#pool-members [data-do=link-move]')?.focus("), 1)
  assert.equal(count(body(workspace, 'function closeMove(){'), 'old.trigger.focus('), 1)
})

test('a member sees no entry', () => {
  for (const canMove of [() => false, undefined])
    assert.equal(connectionControls({canMove, state: () => ({})}).moveEntry(), '')
  // The app asks the same question for the entry as for the dialog behind it.
  assert.equal(count(app, 'canMove:movable'), 1)
  const movable = app.split('const movable=')[1].split('\n')[0]
  for (const part of ["state.self==='mac'", "state.account?.id==='owner'", "state.account.role==='owner'"])
    assert.equal(count(movable, part), 1, part)
  // The portal's button is hidden in the markup and shown only by what moveOptions answers the owner.
  assert.equal(count(page, 'id="move-coordinator" aria-haspopup="dialog" aria-controls="move-dialog" hidden>'), 1)
  const options = body(workspace, 'function moveOptions(){')
  assert.equal(count(options, "latest.account?.id!=='owner'"), 1)
  assert.equal(count(options, "latest.account.role!=='owner'"), 1)
  assert.equal(count(body(workspace, 'function syncMove(){'), "$('move-coordinator').hidden!==!options"), 1)
})

test('a sign-out on the start page clears the copy of the notes and the chat outbox as the one in the workspace does, says the same sentence before it, and still signs out where the clear fails or takes longer than 2 s', async () => {
  // After the sign-out was confirmed, and before the page leaves.
  const press = body(start, 'async function signOut({currentTarget}) {')
  const out = press.indexOf('signOutLocally'),
    clear = press.indexOf('await clearKept()'),
    leave = press.indexOf('history.replaceState')
  assert.ok(out > 0 && out < clear && clear < leave)
  // The clear and the sentence are the workspace's own, and no file of them loads before the menu opens.
  assert.equal(count(start, "import('/workspace-chats.js')"), 1)
  assert.equal(count(start, "const kept = () => import('/workspace-chats.js')"), 1)
  for (const file of ['note-link.js', 'chat-outbox.js']) assert.equal(count(start, file), 0, file)
  assert.equal(count(workspace, 'await clearDevice()'), 1)
  assert.equal(count(workspace, "unsentNote($('signout')"), 1)
  const asking = body(start, 'async function askUnsent() {')
  assert.equal(count(asking, "file.unsentNote(menuSignout, {scope: byId('menu-logout-scope')})"), 1)
  assert.equal(count(asking, '.ask()'), 1)
  assert.equal(count(body(start, 'function showAccount(open) {'), 'if (open) void askUnsent()'), 1)

  // The clear itself, run with a file and a timer of the test.
  const clearing = body(start, 'async function clearKept() {')
  const run = (kept, log, timers) =>
    new Function('kept', 'console', 'setTimeout', `return (async () => {${clearing}\n})()`)(
      kept,
      {error: code => log.push(code)},
      (fire, after) => timers.push({fire, after})
    )
  const calls = [],
    log = []
  await run(async () => ({clearDevice: async (...given) => calls.push(given)}), log, [])
  assert.deepEqual(calls, [[]])
  assert.deepEqual(log, [])
  // A file that does not load, and a clear that throws: a code in the log, and the sign-out goes on.
  await run(async () => Promise.reject(new Error('offline')), log, [])
  await run(async () => ({clearDevice: async () => Promise.reject(new Error('blocked'))}), log, [])
  assert.deepEqual(log, ['clear_failed', 'clear_failed'])
  // A clear that never ends is left behind after 2 s.
  const timers = []
  let over = false
  const slow = run(() => new Promise(() => {}), log, timers).then(() => (over = true))
  await flush()
  assert.equal(over, false)
  assert.deepEqual(
    timers.map(timer => timer.after),
    [2000]
  )
  timers[0].fire()
  await slow
  assert.equal(over, true)
})

test('the entries of part 5h load nothing and show nothing while their class is at today', async () => {
  Object.assign(globalThis, {loadedPages: [], mountedPages: []})
  const entries = entryPages()
  assert.deepEqual(
    Object.entries(entries).map(([name, entry]) => [name, entry.class]),
    [
      ['universes', 'knowledge'],
      ['clipboard', 'clipboard'],
      ['storage', 'storage']
    ]
  )
  // A shell with the hook of both shells: a page is mounted only where its class stands at v1.
  function shellAt(classes) {
    const document = fakeDocument()
    const state = {engine: {contract: 1, classes}}
    const made = createShell({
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
    return {
      made,
      async show(name, seed) {
        if (made.on(entries[name].class))
          await made.mount(name, document.createElement('div'), entries[name].load, seed)
        await flush()
      }
    }
  }
  const graphs = {open: async () => ({})}
  const seeds = name => entrySeed(name, {go: 'aaaaaaaa', graphs, takes: null})
  const today = shellAt({knowledge: 'today', clipboard: 'today', storage: 'today'})
  for (const name of Object.keys(entries)) await today.show(name, seeds(name))
  assert.deepEqual(globalThis.loadedPages, [])
  assert.deepEqual(globalThis.mountedPages, [])
  // At v1 each file is loaded once and gets the seed of its contract.
  const v1 = shellAt({knowledge: 'v1', clipboard: 'v1', storage: 'v1'})
  for (const name of Object.keys(entries)) await v1.show(name, seeds(name))
  assert.deepEqual(globalThis.loadedPages, ['universe-list', 'clip-page', 'storage'])
  assert.deepEqual(globalThis.mountedPages, [
    ['universe-list', {go: {universe: null, entry: 'aaaaaaaa'}, graphs}],
    ['clip-page', null],
    ['storage', {takes: null}]
  ])
  assert.equal(entrySeed('notes', {go: null, graphs, takes: null}), undefined)
  // The app hands the clip page today's ways to the bytes of a file, and the portal none.
  const files = {download: async () => {}}
  assert.deepEqual(entrySeed('clipboard', {go: null, graphs, takes: null, files}), {files})

  // What a link or an opener asked for: one ID is an entry, full or short, and '<universe>/<entry>' names both.
  assert.equal(universeGo(null), null)
  assert.equal(universeGo(''), null)
  assert.equal(universeGo('/'), null)
  assert.deepEqual(universeGo('1b2c3d4e'), {universe: null, entry: '1b2c3d4e'})
  assert.deepEqual(universeGo('uni/ent'), {universe: 'uni', entry: 'ent'})
  assert.deepEqual(universeGo('uni/'), {universe: 'uni', entry: null})

  // Storage gets the takes of this device only where the journal is there: the class media at v1.
  const asked = []
  const journal = {
    createTakeJournal: () => ({
      list: async scope => {
        asked.push(scope)
        return [
          {id: 't1', name: 'Recording', bytes: 2048, startedAt: 1_700_000_000_000, state: 'recoverable', note: 'n1'}
        ]
      }
    })
  }
  const parts = media => ({
    state: () => ({engine: {classes: {media}}}),
    scope: () => 'scope-one',
    load: async () => journal,
    clock: {now: () => 0},
    newId: () => 'id'
  })
  assert.equal(deviceTakes(parts('today')), null)
  assert.equal(deviceTakes({...parts('v1'), state: () => ({})}), null)
  const takes = deviceTakes(parts('v1'))
  assert.deepEqual(asked, [])
  assert.deepEqual(await takes(), [
    {id: 't1', title: 'Recording', size: 2048, at: 1_700_000_000_000, state: 'recoverable'}
  ])
  assert.deepEqual(asked, ['scope-one'])

  // Both shells: the entries and their file come only with the engine, and the hook asks the class of the page.
  assert.equal(count(app, "entries=await import('./page-entries.js')"), 1)
  assert.equal(count(app, 'entries.entryPages()'), 1)
  assert.equal(count(app, 'const mounts=!!product && engineShell.on(product.class)'), 1)
  assert.equal(count(workspace, "import('./page-entries.js')"), 1)
  assert.equal(count(workspace, 'entries.entryPages()'), 1)
  assert.equal(count(workspace, 'engineShell.on(product.class)'), 1)
  for (const shell of [app, workspace]) {
    assert.equal(count(shell, 'entries.entrySeed('), 1)
    assert.equal(count(shell, 'const graphs={async open(choice){'), 1)
    for (const file of ['universe-list.js', 'clip-page.js', 'storage.js', 'take-journal.js'])
      assert.equal(count(shell, file), 0, file)
  }

  // The menu: Storage has an address and no numbered shortcut, and its row stands only where the shell says v1.
  const sidebar = text(web('sidebar.js'))
  const shortcuts = sidebar.split('const shortcutPages=')[1].split('\n')[0]
  assert.equal(count(shortcuts, 'storage'), 0)
  assert.equal(count(sidebar, "item(['storage','Storage','Archive'])"), 1)
  assert.equal(count(text(web('index.html')), 'storage'), 0)
  assert.equal(count(page, 'data-nav="storage"'), 0)
  assert.equal(count(app, "sidebarStorage(!!engineShell?.on('storage'))"), 1)
  assert.equal(count(workspace, "sidebarStorage(!!(latest?.engine && engineShell?.on('storage')))"), 1)
  const placing = body(sidebar, 'export function sidebarStorage(on){')
  const row = {isConnected: false, remove: () => (row.isConnected = false)}
  const clipboard = {after: node => (node.isConnected = true)}
  const rail = {querySelector: () => clipboard}
  const place = (made, on) => new Function('storageRow', 'rail', 'on', placing)(made, rail, on)
  assert.equal(place(null, true), null)
  assert.equal(place(row, false), row)
  assert.equal(row.isConnected, false)
  place(row, true)
  assert.equal(row.isConnected, true)
  place(row, false)
  assert.equal(row.isConnected, false)
})
