// What the app's page does for work on a machine. Failures give counts and names, and print no source.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createShell} from '../../web/engine-shell.js'
import {goBeams, heldCard, localCard, openDesktop, pageDoors, sessionBlocks, words} from '../../web/app-machines.js'
import {accessStates} from '../../web/session-view.js'
import {clock as scripted} from '../support/clock.js'
import {fakeDocument, flush} from './dom.js'

const html = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8')
const app = readFileSync(new URL('../../web/app.js', import.meta.url), 'utf8')
const count = (text, part) => text.split(part).length - 1
const body = start => app.split(start)[1].split('\n}\n')[0]

// The card of this Mac as desktopCards makes it for the fixture of plan 04: its trust line and two management actions.
const fixture = () => ({
  id: 'mac',
  name: 'This Mac',
  online: true,
  local: true,
  message: 'Full control · 1 trusted pairing.',
  actions: [
    {key: 'mac-full-control-', text: 'Manage full control', kind: 'primary', run() {}},
    {key: 'assist-access-owner', text: 'Manage requests', kind: 'soft', run() {}}
  ]
})
const facts = (more = {}) => ({
  online: true,
  busy: false,
  system: true,
  grant: true,
  said: null,
  pending: false,
  open() {},
  back() {},
  ...more
})
const texts = card => card.actions.map(action => action.text)

// A made-up door: it records each call and answers from the table.
function door(replies = {}) {
  const calls = []
  const answer = (entry, input) => {
    const reply = replies[entry]
    if (reply instanceof Error) return Promise.reject(reply)
    return Promise.resolve(typeof reply === 'function' ? reply(input) : (reply ?? {}))
  }
  const client = {
    call(entry, input, options) {
      calls.push([entry, input, options])
      return answer(entry, input)
    },
    ask(given) {
      calls.push(['start', given])
      return {key: 'key_1', result: answer('start', given)}
    }
  }
  return {calls, shell: {engine: client}}
}
const result = (state, problem = null) => ({v: 1, state, problem, steps: [], data: []})

function shellAt(browser) {
  const document = fakeDocument()
  const state = {engine: {contract: 1, classes: {browser}}}
  return createShell({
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
}

// One block of a session, drawn through the blocks of a shell over a made-up door.
// The real block is added as the page adds it, over the scripted clock, and is taken away with the test.
async function drawn(t) {
  const at = shellAt('v1')
  const clock = scripted({at: 1_000})
  const real = await import('../../web/run-preview.js')
  const load = async () => ({drawSession: (host, item, shell) => real.drawSession(host, item, shell, {clock})})
  assert.equal(await sessionBlocks(at.shell, at.on, load), true)
  const blocks = at.shell.blocks
  const document = fakeDocument()
  const calls = []
  const held = []
  const client = {
    call(entry, input, options = {}) {
      calls.push([entry, input])
      if (entry === 'browser.sessions')
        return new Promise((resolve, reject) => {
          held.push(resolve)
          options.signal?.addEventListener('abort', () => reject(Object.assign(Error('aborted'), {code: 'closed'})))
        })
      if (entry === 'inspect')
        return Promise.resolve({ids: {operation: 'op_run'}, steps: [{index: 0, action: 'luma.ask'}]})
      if (entry === 'browser.frame') return new Promise(() => {})
      return Promise.resolve({ok: true, view: null})
    }
  }
  const shell = {surface: 'app', engine: client, online: () => true, go() {}, blocks}
  const host = document.createElement('div')
  document.body.append(host)
  const item = {kind: 'session', id: 'op_1', value: {run: 'run_1', step: 0, operation: 'op_1', action: 'browser.act'}}
  const end = shell.blocks.draw(host, item, shell)
  t.after(() => end?.())
  assert.equal(typeof end, 'function')
  await flush()
  const view = (state, controls, more = {}) => ({
    id: 'session_1',
    operation: 'op_1',
    run: 'run_1',
    step: 0,
    kind: 'tab',
    target: {machine: 'machine_1', title: 'Chromium', place: 'https://example.invalid', profile: null},
    asks: true,
    state,
    reason: null,
    at: {index: 1, count: 4, label: null},
    say: null,
    private: false,
    blocked: null,
    frames: true,
    revision: 1,
    seenAt: 0,
    controls,
    ...more
  })
  const show = async next => {
    await clock.advance(200)
    await flush()
    assert.equal(held.length, 1, 'one held read of the sessions')
    held.pop()({sessions: [next], after: calls.length})
    await flush()
  }
  const press = async word => {
    const button = host.all().find(node => node.tag === 'button' && !node.hidden && node.textContent === word)
    assert.ok(button, `no button ${word}`)
    button.click()
    await flush()
  }
  return {calls, host, end, show, press, view}
}

test('the card of this Mac, online and with full control, has Open desktop first and its management beside it. Pressed it says that this Mac is ready and that the person is at it, with no picture. The card of another Mac shows the session of a made-up helper. Back returns to the same chat, draft and scroll', async () => {
  const card = localCard(fixture(), facts())
  assert.deepEqual(texts(card), ['Open desktop', 'Manage full control', 'Manage requests'])
  assert.deepEqual(
    card.actions.map(action => action.kind),
    ['primary', 'soft', 'soft']
  )
  assert.equal(card.message, 'Full control · 1 trusted pairing.')
  // The press: the machine of the host, then one screens.control. No session and no frame is asked for.
  const at = door({'providers.list': {own: 'machine_1'}, start: result('done')})
  const said = await openDesktop(at.shell)
  assert.deepEqual(said, {ready: true, text: 'This Mac is ready. You are at it.'})
  assert.deepEqual(
    at.calls.map(call => call[0]),
    ['providers.list', 'start']
  )
  assert.deepEqual(at.calls[1][1], {action: 'screens.control', input: {machine: 'machine_1'}, wait: 20})
  const ready = localCard(fixture(), facts({said}))
  assert.equal(ready.message, words.ready)
  assert.deepEqual(texts(ready), ['Back to chat', 'Manage full control', 'Manage requests'])
  // Back closes the dialog over the chat and changes neither the chat nor its field. From the page it goes back.
  const back = body('function localDesktop(a,card){')
  assert.equal(count(back, "if(remotes.showing('desktops')) remotes.close()"), 1)
  assert.equal(count(back, 'else history.back()'), 1)
  assert.equal(count(back, 'navigate('), 0)
  assert.equal(count(back, 'input.value='), 0)
  // The card of another Mac is today's, with its session, and only this Mac goes through localDesktop.
  const cards = body('function desktopCards(){')
  assert.equal(count(cards, 'if(!access.local) return heldDesktop(d.id,desktopControl(device,{'), 1)
  assert.equal(count(cards, 'session,queueAction:desktopQueueAction'), 2)
  assert.equal(count(cards, 'return localDesktop(a,{...device,local:true,message,actions,session,'), 1)
  // An answer that is not done says so and never that the Mac is ready.
  for (const [state, problem, text] of [
    ['failed', 'unsupported', words.system],
    ['failed', 'target_not_granted', words.grant],
    ['running', null, words.waiting],
    ['blocked', 'busy', words.failed]
  ]) {
    const no = door({'providers.list': {own: 'machine_1'}, start: result(state, problem)})
    assert.deepEqual(await openDesktop(no.shell), {ready: false, text})
  }
  const lost = door({'providers.list': Object.assign(Error('offline'), {status: 0})})
  assert.deepEqual(await openDesktop(lost.shell), {ready: false, text: words.failed})
  assert.equal(lost.calls.length, 1)
})

test('without the owner’s grant, and without a permission of the system: each is named, with the setting of the system. Nothing is viewed', () => {
  const grant = localCard(fixture(), facts({grant: false}))
  assert.equal(grant.message, words.grant)
  assert.deepEqual(texts(grant), ['Manage full control', 'Manage requests'])
  const system = localCard(fixture(), facts({system: false}))
  assert.equal(system.message, words.system)
  assert.ok(system.message.includes('System Settings'))
  assert.ok(system.message.includes('Screen & System Audio Recording'))
  assert.ok(system.message.includes('Accessibility'))
  assert.deepEqual(texts(system), ['Manage full control', 'Manage requests'])
  // Offline, or while a share of this Mac stands, the card is today's.
  const offline = localCard(fixture(), facts({online: false}))
  assert.equal(offline.message, fixture().message)
  assert.deepEqual(texts(offline), ['Manage full control', 'Manage requests'])
  assert.deepEqual(texts(localCard(fixture(), facts({busy: true}))), ['Manage full control', 'Manage requests'])
  // The facts come from the state that the hub gave, and the press alone asks the door.
  const local = body('function localDesktop(a,card){')
  assert.equal(count(local, 'system:!!(a?.hostAvailable??a?.available)'), 1)
  assert.equal(count(local, 'grant:!!a?.accounts?.includes(state.account.id)'), 1)
  assert.equal(count(local, 'machineWork.openDesktop(engineShell.shell)'), 1)
})

test('a draft is there: nothing opens by itself, and one Open control says why', () => {
  const connect = {key: 'request', text: 'Connect', disabled: true, run() {}}
  const card = {id: 'm2', message: 'Ready.', actions: [connect]}
  const held = heldCard(card, true)
  assert.equal(held.message, words.draft)
  assert.deepEqual(held.actions, [connect])
  // Without a draft, and for a card that is not held back, nothing changes.
  assert.equal(heldCard(card, false), card)
  const free = {id: 'm2', message: 'Ready.', actions: [{...connect, disabled: false}]}
  assert.equal(heldCard(free, true), free)
  const held2 = body('function heldDesktop(id,card){')
  assert.equal(count(held2, '!popup && !!(input.value || uploads.pending)'), 1)
  // While it waits, Open desktop of this Mac cannot be pressed twice.
  assert.equal(localCard(fixture(), facts({pending: true})).actions[0].disabled, true)
})

test('class browser at v1: a run shows its block under the running turn, and Watch, Take over, Hand back and Stop reach the made-up door. At today no new file is requested', async t => {
  const today = shellAt('today')
  let loads = 0
  const load = async () => (loads++, {drawSession: () => () => {}})
  assert.equal(await sessionBlocks(today.shell, today.on, load), false)
  assert.equal(loads, 0)
  assert.equal(today.shell.blocks.draw({}, {kind: 'session'}, today.shell), null)
  // In the page: no static import, and the module is asked for behind the class alone.
  assert.equal(count(app, "from './app-machines.js'"), 0)
  assert.equal(count(app, "from './run-preview.js'"), 0)
  const loader = body('async function loadEngine(){')
  assert.equal(count(loader, "if(engineShell.on('browser')){"), 1)
  assert.ok(loader.indexOf("if(engineShell.on('browser')){") < loader.indexOf("import('./app-machines.js')"))
  assert.equal(count(loader, 'await made.sessionBlocks(engineShell.shell,engineShell.on)'), 1)

  // At v1 the real block is added once, and the chat's frame draws it through the shell.
  const {calls, end, show, press, view} = await drawn(t)
  await show(view('working', ['watch', 'take_over', 'stop']))
  await press('Watch')
  await press('Take over')
  await show(view('yours', ['hand_back', 'private', 'watch', 'stop'], {revision: 2}))
  await press('Hand back')
  await press('Stop')
  const sent = () => calls.filter(call => !['browser.sessions', 'inspect'].includes(call[0]))
  assert.ok(sent().some(call => call[0] === 'browser.frame' && call[1].session === 'session_1'))
  assert.deepEqual(
    sent()
      .filter(call => call[0] === 'browser.control')
      .map(call => call[1].op),
    ['take_over', 'hand_back']
  )
  assert.ok(sent().some(call => call[0] === 'stop' && call[1].operation === 'op_run'))
  end()
})

test('the three dialogs, and a tmux row in every state, say what the shared files say', () => {
  // One dialog in the page: its close control has no words of its own, and Use Beams names the same dialog.
  assert.equal(count(html, '<dialog id="chat-remote-dialog"'), 1)
  assert.equal(count(html, 'chat-beams-dialog'), 0)
  assert.equal(count(html, 'Back to chat'), 0)
  assert.equal(
    count(html, '<button type="button" class="cr-back" aria-label="Close" title="Close" autofocus></button>'),
    1
  )
  assert.equal(count(html, 'aria-controls="chat-remote-dialog"'), 4)
  // The page builds none of the three itself: all come from web/chat-remotes.js.
  assert.equal(count(app, 'const beamChat=chatBeams({'), 1)
  assert.equal(count(app, 'const remotes=chatRemotes({'), 1)
  assert.equal(count(app, 'showModal()'), count(app, 'dialog.showModal()'))
  // A tmux row takes its control and its sentence from web/session-view.js, through the pool: the page has none.
  assert.equal(count(app, 'const pool=poolPanel({...ui,owner:true,api,loadSessionView,'), 1)
  for (const [state, {control, reason}] of Object.entries(accessStates)) {
    assert.ok(control !== 'none' || reason, state)
    if (reason.length > 12) assert.equal(count(app, reason), 0, state)
  }
  assert.equal(count(app, 'accessOf('), 0)
})

test('the old commands and links of the page land where they did', () => {
  assert.equal(count(app, "case 'browsers': case 'desktops': case 'beams':"), 1)
  assert.equal(
    count(app, "installPage(host,{privateAccess:true,pool:()=>navigate('pool'),beams:()=>navigate('beams')})"),
    1
  )
  assert.equal(count(app, "updateDesktops=remoteDesktops($('#desktops'),navigate)"), 1)
  assert.equal(count(app, 'screen:()=>assist,go:navigate,desktopCards,desktopTarget:reviewTarget,browserActions,'), 1)
  // The shell's go keeps every route it had, and takes beams only where the class browser is at v1.
  const loader = body('async function loadEngine(){')
  assert.equal(count(loader, "if(route==='agent-setup') void openSetupEntry();"), 1)
  assert.equal(
    count(loader, "else if(route==='chat' || route==='new' || ownerScreens.includes(route)) navigate(route,id)"),
    1
  )
})

test('Open a page for Luma reaches browser.open once. Open setup opens the Beams dialog. A waiting connection shows Use this connection only for the session of another viewer', async t => {
  const at = door({'browser.open': {tab: 'tab_1', revision: 1, address: 'https://example.invalid/'}})
  const doors = pageDoors(at.shell)
  assert.deepEqual(await doors.openPage('https://example.invalid/'), {
    tab: 'tab_1',
    revision: 1,
    address: 'https://example.invalid/'
  })
  assert.deepEqual(at.calls, [['browser.open', {address: 'https://example.invalid/'}, {once: true}]])
  // A refusal keeps its code, and the dialog says its own sentence.
  const no = pageDoors(door({'browser.open': Object.assign(Error('unsupported'), {code: 'unsupported'})}).shell)
  await assert.rejects(no.openPage('https://example.invalid/'), {message: '', code: 'unsupported'})
  await assert.rejects(pageDoors({engine: null}).openPage('https://example.invalid/'), {code: 'coordinator_offline'})
  assert.equal(count(app, 'openPage:address=>pageDoors.openPage(address),'), 1)

  // Open setup: the trigger of the chat's Beams dialog is pressed. Where the chat has none, the page of Beams.
  const presses = []
  goBeams({disabled: false, click: () => presses.push('click')}, page => presses.push(page))
  goBeams({disabled: true, click: () => presses.push('click')}, page => presses.push(page))
  goBeams(null, page => presses.push(page))
  assert.deepEqual(presses, ['click', 'beams', 'beams'])
  assert.equal(
    count(
      body('async function loadEngine(){'),
      "else if(route==='beams' && machineWork) machineWork.goBeams($('#use-beams'),navigate);"
    ),
    1
  )

  // A connection that waits: the block that the shell adds offers Use this connection for another viewer's alone.
  const block = await drawn(t)
  const words = () =>
    block.host
      .all()
      .filter(node => node.tag === 'button' && !node.hidden)
      .map(node => node.textContent)
  const waiting = reason => block.view('held', ['continue', 'stop'], {kind: 'screen', frames: false, reason})
  await block.show(waiting('person_step'))
  assert.equal(words().includes('Use this connection'), false)
  await block.show({...waiting('other_session'), revision: 2})
  assert.equal(words().includes('Use this connection'), true)
  block.end()
  assert.equal(count(app, 'Use this connection'), 0)
})

test('the browsers dialog lists the open pages and closes one', async () => {
  const at = door({
    'browser.tabs': {
      tabs: [
        {tab: 'tab_1', revision: 3, origin: 'https://one.invalid', working: true},
        {tab: 'tab_2', revision: 1, origin: 'https://two.invalid', working: false}
      ]
    },
    'browser.close': input => ({closed: input.tab === 'tab_1'})
  })
  const doors = pageDoors(at.shell)
  assert.deepEqual(await doors.openPages(), [
    {tab: 'tab_1', origin: 'https://one.invalid', working: true},
    {tab: 'tab_2', origin: 'https://two.invalid', working: false}
  ])
  assert.deepEqual(await doors.closePage('tab_1'), {closed: true})
  assert.deepEqual(await doors.closePage('tab_9'), {closed: false})
  assert.deepEqual(
    at.calls.map(call => [call[0], call[1]]),
    [
      ['browser.tabs', {}],
      ['browser.close', {tab: 'tab_1'}],
      ['browser.close', {tab: 'tab_9'}]
    ]
  )
  // At today the dialog has neither the field nor the list, and asks no door.
  assert.equal(
    count(app, 'openPages:async()=>pageDoors?pageDoors.openPages():[],closePage:tab=>pageDoors.closePage(tab),'),
    1
  )
  assert.equal(count(app, "const openPageForm=$('#chat-browsers .cr-open-page')\nopenPageForm.remove()"), 1)
  assert.equal(count(body('async function loadEngine(){'), "$('#chat-browsers').prepend(openPageForm)"), 1)
})
