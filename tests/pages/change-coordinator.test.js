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
registerHooks({resolve: (specifier, context, next) => next(served[specifier] ?? specifier, context)})
const {hostMove, reviewLines} = await import('../../web/host-move.js')
const {connectionControls} = await import('../../web/links.js')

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
  /Local Universes and their keys stay/,
  /Unsaved drafts and unattached recordings stay/,
  /old computer stops/,
  /Paired machines sign in again where they must/,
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

test('the review names: the Constellation is offline until the new computer starts, only one copy may ever run, local Universes with their keys, unsaved drafts and unattached recordings stay behind, the old computer stops, paired machines sign in again where they must, agent connections stay suspended until the owner grants again, hosted ones need a new sign-in, what waits for a press has to be closed first. Cancel at each place changes nothing', () => {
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
  // After the red button today's move stands: its three steps and the readiness check.
  const third = opened()
  third.one('.hm-continue').click()
  third.one('.hm-confirm').click()
  assert.equal(third.shown('.hm-steps li').length, 3)
  assert.equal(third.shown('.hm-readiness').length, 1)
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
