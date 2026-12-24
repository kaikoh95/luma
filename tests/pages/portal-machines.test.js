// What the portal's page does for work on a machine (piece s5g-portal). The shared files of web/ are the real ones,
// so a fixture gives here what it gives in the app. Failures give counts and names, and print no source.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import test from 'node:test'
import {
  paced,
  pageDoors,
  sessionBlocks,
  showOpenPage,
  terminalAccess,
  waitsOn
} from '../../site/public/workspace-machines.js'
import {assets} from '../../site/server.js'
import {createShell} from '../../web/engine-shell.js'
import {drawSession} from '../../web/run-preview.js'
import {accessOf, accessStates} from '../../web/session-view.js'
import {clock as scripted} from '../support/clock.js'
import {fakeDocument, flush} from './dom.js'

const stub = source => `data:text/javascript,${encodeURIComponent(source)}`
const web = name => new URL('../../web/' + name, import.meta.url).href
const served = {
  '/icons.js': web('icons.js'),
  '/sidebar.js': web('sidebar.js'),
  '/browser-review.js': stub('export const mountBrowsers=()=>({update(){},dispose(){}}),publicStart=()=>false')
}
registerHooks({resolve: (specifier, context, next) => next(served[specifier] ?? specifier, context)})
// The shared card file looks for the rail of its page when it loads. This page has none.
globalThis.document = fakeDocument()
const {desktopControl} = await import('../../web/sidebar.js')
delete globalThis.document
const {desktopBlocked} = await import('../../web/assist.js')
const {chatRemotes} = await import('../../web/chat-remotes.js')

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8')
const script = read('site/public/workspace.js')
const html = read('site/public/workspace.html')
const own = read('site/public/workspace-machines.js')
const count = (text, part) => text.split(part).length - 1

const CONTROLS = {
  working: ['watch', 'take_over', 'stop'],
  held: ['continue', 'take_over', 'watch', 'stop'],
  yours: ['hand_back', 'private', 'watch', 'stop'],
  ended: []
}
const view = (more = {}) => ({
  id: 'session_1',
  operation: 'op_1',
  run: 'run_1',
  step: 0,
  kind: 'tab',
  target: {machine: 'machine_1', title: 'Chromium', place: 'https://example.invalid', profile: null, tab: 't1'},
  asks: true,
  state: 'working',
  reason: null,
  at: {index: 1, count: 4, label: null},
  say: null,
  private: false,
  blocked: null,
  frames: true,
  revision: 1,
  seenAt: 0,
  ...more,
  controls: more.controls ?? CONTROLS[more.state ?? 'working']
})
const waiting = (more = {}) =>
  view({
    kind: 'screen',
    state: 'held',
    reason: 'person_step',
    frames: false,
    controls: ['continue', 'stop'],
    target: {machine: 'studio', title: 'Studio Mac', place: null, profile: null, tab: null},
    ...more
  })
const item = (action = 'browser.act') => ({
  kind: 'session',
  id: 'op_1',
  value: {run: 'run_1', step: 0, operation: 'op_1', action}
})

// The portal's shell over a made-up relay. answers[entry](input) gives what the door answers.
function portal({classes = {browser: 'v1'}, state, answers = {}} = {}) {
  const document = fakeDocument()
  const clock = scripted({at: 1_000_000})
  const sends = []
  const doors = {
    'browser.sessions': () => ({sessions: [], after: sends.length}),
    inspect: () => ({ids: {operation: 'op_run'}, steps: [{index: 0, action: 'luma.ask'}]}),
    ...answers
  }
  const raw = async (entry, input) => {
    sends.push({entry, input, at: clock.now()})
    const answer = await doors[entry](input)
    return entry === 'inspect' ? {result: answer} : {value: answer}
  }
  const engine = createShell({
    surface: 'portal',
    send: paced(raw, {clock}),
    today: async () => ({}),
    state: () => state ?? {engine: {contract: 1, classes, machine: 'machine_coordinator'}},
    go: () => {},
    toast: () => {},
    modal: () => () => {},
    scope: () => 'one',
    online: () => true,
    clock,
    document
  })
  const loads = []
  const load = async () => {
    loads.push(clock.now())
    return {drawSession: (host, given, shell) => drawSession(host, given, shell, {clock})}
  }
  const block = async (given = item()) => {
    const host = document.createElement('div')
    document.body.append(host)
    const dispose = engine.shell.blocks.draw(host, given, engine.shell)
    await flush()
    const buttons = () =>
      host.all().filter(node => node.tag === 'button' && !node.closest('form') && !node.hidden && !node.disabled)
    return {
      host,
      dispose,
      words: () => buttons().map(node => node.textContent),
      text: () =>
        host
          .all()
          .filter(node => !node.hidden)
          .map(node => node.own)
          .join(' '),
      async press(word) {
        buttons()
          .find(node => node.textContent === word)
          .click()
        await flush()
      }
    }
  }
  return {
    document,
    clock,
    sends,
    engine,
    loads,
    load,
    block,
    count: entry => sends.filter(send => send.entry === entry).length,
    async advance(ms) {
      await clock.advance(ms)
      await flush()
    }
  }
}

// The markup of the dialog as site/public/workspace.html holds it.
function dialogPage(t) {
  const document = fakeDocument()
  const make = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props)
    node.append(...children)
    return node
  }
  const browsers = make(
    'section',
    {id: 'chat-browsers', hidden: true},
    make('div', {className: 'cr-current'}),
    make('div', {className: 'cr-tabs'})
  )
  const desktops = make(
    'section',
    {id: 'chat-desktops', hidden: true},
    make('div', {className: 'cr-screen'}),
    make('div', {className: 'cr-machines'})
  )
  const dialog = make(
    'dialog',
    {id: 'chat-remote-dialog', open: false},
    make(
      'div',
      {className: 'cr-header'},
      make('h2', {id: 'chat-remote-title'}),
      make('button', {className: 'cr-back', textContent: 'Back to chat'})
    ),
    make('div', {className: 'cr-body'}, desktops, browsers)
  )
  const tool = name => make('button', {textContent: name, dataset: {chatRemote: name}})
  document.body.append(dialog, make('div', {id: 'chat-remote-tools'}, tool('desktops'), tool('browsers')))
  document.querySelector = selector =>
    selector === 'dialog[open]' ? (document.body.querySelectorAll('dialog').find(node => node.open) ?? null) : null
  const set = {
    document,
    MutationObserver: class {
      observe() {}
    }
  }
  for (const [name, value] of Object.entries(set)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, {value, configurable: true, writable: true})
    t.after(() => (before ? Object.defineProperty(globalThis, name, before) : delete globalThis[name]))
  }
  return {document, dialog, browsers}
}
const remotes = doors =>
  chatRemotes({
    context: () => 'chat-1',
    desktopCards: () => [],
    desktopTarget: () => null,
    screen: () => null,
    go() {},
    browserData: () => ({rows: [], chatId: 'c1'}),
    browserActions: () => ({}),
    ...doors
  })

// The card of a desktop as desktopCards of the portal hands it to the shared file.
const mac = {id: 'studio', name: 'Studio Mac', platform: 'macos', online: true}
const card = blocked =>
  desktopControl(mac, {
    ready: true,
    available: true,
    occupied: false,
    pending: false,
    trusted: true,
    blocked: desktopBlocked(blocked),
    request() {}
  })

test('the same fixtures as in the app give the same state, control and words: desktop card, dialog, tmux row, preview', async t => {
  // Desktop card: the portal hands the words of the shared file to the shared card, and nothing of its own.
  assert.deepEqual(
    card(undefined).actions.map(action => action.text),
    ['Connect']
  )
  assert.equal(count(script, 'blocked:desktopBlocked(screenTarget(latest.assistance,d.id)?.blocked)'), 1)

  // Dialog: one dialog in the page, and the part for a page of Luma's browser is the shared one.
  assert.equal(count(html, '<dialog id="chat-remote-dialog"'), 1)
  assert.equal(count(html, 'id="chat-beams-dialog"'), 0)
  assert.equal(count(html, 'id="use-beams" aria-haspopup="dialog" aria-controls="chat-remote-dialog"'), 1)
  const p = dialogPage(t)
  const chat = remotes(pageDoors(() => null))
  t.after(() => chat.close())
  assert.equal(p.browsers.querySelector('.cr-open-page').querySelector('h3').textContent, 'Open a page for Luma')

  // tmux row: what the portal knows, through accessOf of the shared file.
  const row = {name: 'work', ref: 'a'.repeat(32)}
  const online = {id: 'studio', online: true}
  const told = facts => {
    const {online: on, grant} = terminalAccess({browserOnline: true, device: online, ...facts})
    return accessOf(row, {online: on, grant, attached: false, link: 'up', supported: true, ended: false, stale: false})
  }
  const cases = [
    [{live: {id: 'owner', direct: true}}, 'ready'],
    [{session: {terminalV1: true, terminalInline: true}}, 'ready'],
    [{session: {terminalV1: true, terminalInline: false}}, 'viewOnly'],
    [{session: {terminalV1: false}}, 'noGrant'],
    [{}, 'noGrant'],
    [{had: true}, 'expired'],
    [{live: {id: 's1'}, device: {id: 'studio', online: false}}, 'offline'],
    [{live: {id: 's1'}, browserOnline: false}, 'offline'],
    [{live: {id: 's1'}, device: undefined}, 'offline']
  ]
  for (const [facts, state] of cases) assert.deepEqual(told(facts), {state, ...accessStates[state]}, state)
  assert.equal(count(script, 'terminalAccess('), 1)
  assert.equal(count(script, 'online:()=>access().online,grant:()=>access().grant'), 1)
  // A row keeps standing while its computer is away or its grant has ended, so that it can say why.
  assert.equal(count(script, '!inventory.active() && !inventory.kept()) clearInventory()'), 4)
  assert.equal(count(script, '!inventory.active()) clearInventory()'), 0)

  // Preview: the block that the shell draws is drawSession of the shared file.
  const w = portal({answers: {'browser.sessions': () => ({sessions: [view()], after: 1})}})
  sessionBlocks(w.engine, {load: w.load})
  const b = await w.block()
  t.after(b.dispose)
  assert.match(b.text(), /Chromium · https:\/\/example\.invalid/)
  assert.match(b.text(), /Luma is working/)
  assert.match(b.text(), /Step 2 of 4/)
  assert.deepEqual(b.words(), ['Watch', 'Steer', 'Take over', 'Stop'])
  // Open setup of a block goes to the Beams page, which the portal has under that name.
  assert.equal(count(html, 'data-page="beams" id="beams"'), 1)
  assert.equal(count(script, "beams:'"), 0)
})

test('A locked screen does', () => {
  const words = desktopBlocked('locked')
  assert.ok(words.length > 20)
  const locked = card('locked')
  assert.equal(locked.message, words)
  assert.deepEqual(locked.actions, [])
  assert.equal(locked.connect, undefined)
})

test('the portal refuses nothing on a block that the shared file has no words for, so a Secure Input flag hides and blocks nothing', () => {
  assert.equal(desktopBlocked('secure-input'), '')
  assert.equal(card('secure-input').actions[0].text, 'Connect')
  assert.equal(typeof card('secure-input').connect, 'function')
  // Every place of the page that reads a block asks the shared words, and none takes the bare value.
  assert.equal(count(script, '.blocked'), count(script, 'desktopBlocked('))
  for (const bare of ['.blocked &&', '.blocked ||', '.blocked)?.', '!!target?.blocked'])
    assert.equal(count(script, bare), 0, bare)
})

test('Connect from a chat keeps the chat: the blank one of today does not open, and the waiting run shows the session', async t => {
  const sessions = {list: [waiting()]}
  const w = portal({answers: {'browser.sessions': () => ({sessions: sessions.list, after: w.sends.length})}})
  const shell = () => w.engine.shell
  // One read at the press says whether a run waits for this very desktop.
  assert.equal(await waitsOn(shell, 'studio'), true)
  assert.deepEqual(w.sends, [{entry: 'browser.sessions', input: {run: null, after: null, wait: 0}, at: w.clock.now()}])
  assert.equal(await waitsOn(shell, 'other'), false)
  for (const other of [
    waiting({reason: 'other_session'}),
    waiting({state: 'working', reason: null}),
    waiting({state: 'ended', reason: null}),
    waiting({kind: 'beam'})
  ]) {
    sessions.list = [other]
    assert.equal(await waitsOn(shell, 'studio'), false)
  }
  assert.equal(await waitsOn(() => null, 'studio'), false)
  const before = w.sends.length
  assert.equal(await waitsOn(() => portal({state: {}}).engine.shell, 'studio'), false)
  assert.equal(w.sends.length, before)
  // Then the chat that is open stays: no blank one, no other target and no other draft.
  assert.equal(count(script, 'waitsOn(browserShell,target)'), 1)
  assert.equal(count(script, "const thread=source==='chat'?activeChat():waits?chatId:blankChat()"), 1)
  assert.equal(count(script, 'else if(!waits){'), 1)

  // The run that waits shows its session, and after the connection the same block says that Luma works.
  sessions.list = [waiting()]
  sessionBlocks(w.engine, {load: w.load})
  const b = await w.block(item('screens.control'))
  t.after(b.dispose)
  await w.advance(2000)
  assert.match(b.text(), /Connect to Studio Mac in Remotes/)
  assert.deepEqual(b.words(), ['Continue', 'Steer', 'Stop'])
  sessions.list = [waiting({state: 'working', reason: null, controls: ['stop'], revision: 2})]
  await w.advance(3000)
  assert.match(b.text(), /Luma is working/)
  assert.doesNotMatch(b.text(), /Connect to/)
})

test("Connect on the coordinator's own desktop, which the page knows as mac, keeps the chat where a held screen session names state.engine.machine, and a session of another machine does not", async () => {
  const sessions = {list: [waiting({target: {machine: 'machine_coordinator', title: 'Coordinator Mac'}})]}
  const w = portal({answers: {'browser.sessions': () => ({sessions: sessions.list, after: 1})}})
  const shell = () => w.engine.shell
  assert.equal(await waitsOn(shell, 'mac'), true)
  assert.equal(await waitsOn(shell, 'machine_coordinator'), true)
  assert.equal(await waitsOn(shell, 'studio'), false)
  sessions.list = [waiting()]
  assert.equal(await waitsOn(shell, 'mac'), false)
  sessions.list = [waiting({target: {machine: 'mac', title: 'Another'}})]
  assert.equal(await waitsOn(shell, 'mac'), false)
})

test('pictures over the relay at most once a second, and none with the block closed. The whole page stays inside 150 sends a minute with one held read and one picture', async t => {
  // The busiest minute: the door answers both reads at once, as it does while a task changes all the time.
  let seq = 0
  const w = portal({
    answers: {
      'browser.sessions': () => ({sessions: [view()], after: w.sends.length}),
      'browser.frame': () => ({
        seq: ++seq,
        at: 0,
        type: 'image/jpeg',
        data: 'AAAA',
        width: 800,
        height: 600,
        revision: 1
      })
    }
  })
  sessionBlocks(w.engine, {load: w.load})
  const b = await w.block()
  t.after(b.dispose)
  await w.advance(60_000)
  assert.equal(w.count('browser.frame'), 0)
  assert.ok(w.count('browser.sessions') <= 31)

  const from = w.sends.length
  await b.press('Watch')
  await w.advance(60_000)
  const minute = w.sends.slice(from)
  const at = entry => minute.filter(send => send.entry === entry).map(send => send.at)
  const frames = at('browser.frame')
  assert.ok(frames.length >= 55 && frames.length <= 61, String(frames.length))
  assert.ok(frames.every((time, index) => index === 0 || time - frames[index - 1] >= 1000))
  const reads = at('browser.sessions')
  assert.ok(reads.length <= 31, String(reads.length))
  assert.ok(reads.every((time, index) => index === 0 || time - reads[index - 1] >= 2000))
  // What the page sends by itself: its state, at the quickest once in 1,050 ms (schedule of workspace.js).
  assert.equal(count(script, 'focused && Date.now()<fastThrough?1050:'), 1)
  const page = Math.ceil(60_000 / 1050)
  assert.ok(minute.length + page <= 150, String(minute.length + page))
  // Every entry of the engine goes through the pace, and no other send of the page does.
  assert.equal(
    count(
      script,
      "send:paced((entry,input,{signal,long}={})=>task('engine',{entry,input},undefined,signal,{long}),{clock:pageClock})"
    ),
    1
  )

  await b.press('Stop viewing')
  const closed = w.count('browser.frame')
  await w.advance(10_000)
  assert.equal(w.count('browser.frame'), closed)
})

test('web/run-preview.js and its style are served with the revision, and loaded only at v1', async () => {
  const site = assets()
  for (const path of ['/run-preview.js', '/run-preview.css', '/workspace-machines.js'])
    assert.equal(site.pages.get(path)?.versioned, path + '?v=' + site.version, path)
  const text = name => site.pages.get(name).files.identity.toString('utf8')
  assert.equal(count(text('/workspace-machines.js'), "import('/run-preview.js?v=" + site.version + "')"), 1)
  assert.equal(count(text('/run-preview.js'), "'/run-preview.css?v=" + site.version + "'"), 1)
  // Nothing but the one import names the file, so no page asks for it by itself.
  assert.equal(count(own, 'run-preview'), 1)
  for (const page of [script, html, read('site/public/workspace-view.js')]) assert.equal(count(page, 'run-preview'), 0)

  // A member's page has no engine field, and a class may stand at today: no block is added and nothing is asked for.
  for (const state of [{}, {engine: {contract: 1, classes: {browser: 'today'}}}]) {
    const w = portal({state})
    sessionBlocks(w.engine, {load: w.load})
    const host = w.document.createElement('div')
    assert.equal(w.engine.shell.blocks.draw(host, item(), w.engine.shell), null)
    assert.deepEqual(w.loads, [])
  }
  // At v1 the kind is added once for a shell, and the file is asked for at the first block.
  const w = portal()
  sessionBlocks(w.engine, {load: w.load})
  sessionBlocks(w.engine, {load: w.load})
  assert.deepEqual(w.loads, [])
  const b = await w.block()
  assert.equal(w.loads.length, 1)
  b.dispose()
  assert.equal(count(script, 'sessionBlocks(engineShell)'), 1)
})

test('the browsers dialog of the portal lists the open pages and closes one', async t => {
  const p = dialogPage(t)
  let tabs = [
    {tab: 't1', revision: 3, origin: 'https://one.example.org', working: false},
    {tab: 't2', revision: 1, origin: 'https://two.example.org', working: true}
  ]
  let on = true
  const calls = []
  const client = {
    call: async (entry, input, options) => {
      calls.push({entry, input, options})
      if (entry === 'browser.tabs') return {tabs: structuredClone(tabs)}
      if (entry === 'browser.close') {
        const closed = tabs.some(one => one.tab === input.tab)
        tabs = tabs.filter(one => one.tab !== input.tab)
        return {closed}
      }
      if (input.address.startsWith('file:')) throw Object.assign(Error('unsupported'), {code: 'unsupported'})
      return {tab: 't3', revision: 1, address: input.address}
    }
  }
  const chat = remotes(pageDoors(() => (on ? {engine: client} : null)))
  t.after(() => chat.close())
  const part = p.browsers.querySelector('.cr-open-page')
  const rows = () =>
    part
      .querySelectorAll('li')
      .map(row => [row.querySelector('span').textContent, row.querySelector('button').textContent])

  chat.open('browsers')
  await flush()
  assert.deepEqual(calls, [{entry: 'browser.tabs', input: {}, options: undefined}])
  assert.deepEqual(rows(), [
    ['https://one.example.org', 'Close'],
    ['https://two.example.org', 'Close and stop this work']
  ])
  part.querySelectorAll('li')[0].querySelector('button').click()
  await flush()
  assert.deepEqual(
    calls.slice(1).map(call => [call.entry, call.input]),
    [
      ['browser.close', {tab: 't1'}],
      ['browser.tabs', {}]
    ]
  )
  assert.deepEqual(rows(), [['https://two.example.org', 'Close and stop this work']])

  // Open a page: one try of browser.open, and a refusal in words and never as a code.
  const form = part.querySelector('form')
  const open = async address => {
    form.querySelector('input').value = address
    form.onsubmit({preventDefault() {}})
    await flush()
  }
  await open('https://three.example.org/')
  assert.deepEqual(calls[3], {
    entry: 'browser.open',
    input: {address: 'https://three.example.org/'},
    options: {once: true}
  })
  assert.match(form.textContent, /Open\. Ask Luma in the chat to use it\./)
  await open('file:///etc')
  assert.match(form.textContent, /Luma’s browser is not running on this computer\./)
  assert.doesNotMatch(form.textContent, /unsupported/)

  // The portal hands the three in once, and the part stands only where this page has the door.
  assert.equal(count(script, '...pageDoors(browserShell)'), 1)
  assert.equal(count(script, 'showOpenPage('), 1)
  showOpenPage(p.browsers, part, false)
  assert.equal(p.browsers.querySelector('.cr-open-page'), null)
  on = false
  await assert.rejects(pageDoors(() => null).openPage('https://one.example.org/'), /not running/)
  showOpenPage(p.browsers, part, true)
  showOpenPage(p.browsers, part, true)
  assert.equal(p.browsers.children[0], part)
  assert.equal(p.browsers.querySelectorAll('.cr-open-page').length, 1)
})
