// Contract 5.19, PUT TOGETHER, through the one door: machinePorts over providerPorts under openEngine. The programs,
// the browser, the extension of Beam, the native helper and the reader's server are doubles in memory.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {EventEmitter} from 'node:events'
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {PassThrough} from 'node:stream'
import test from 'node:test'
import {Assistance} from '../../hub/assist.js'
import {openEngine} from '../../hub/cutover.js'
import {createProducts} from '../../hub/engine-products.js'
import {machinePorts} from '../../hub/machine-ports.js'
import {providerPorts} from '../../hub/provider-ports.js'
import {clock, random} from '../support/clock.js'
import {desktop} from '../support/desktop.js'
import {models as modelPort} from '../support/models.js'
import {fakeTabs, shop} from '../support/tab.js'
import {tempFolder} from '../support/temp.js'

const ACCOUNT = '11111111-1111-4111-8111-111111111111',
  WORKSPACE = '22222222-2222-4222-8222-222222222222'
const START = 1_800_000_000_000
const keychain = async () => ({key: Buffer.alloc(32, 7).toString('base64')})
const PROGRAMS = ['codex', 'claude', 'gemini-cli']
// A help that names the flags by which claude hands its questions on.
const ASKS = '--print --input-format --output-format --permission-prompts'
const PROFILE = '33333333-3333-4333-8333-333333333333'
const FLOW = {
  id: 'flow_orders',
  name: 'Orders',
  revision: 3,
  url: 'https://shop.example.com/cart',
  steps: [{op: 'click'}]
}
// A second Mac of the owner, paired with today's hub. No link leads to it in this part.
const FAR = {
  id: 'device_far',
  name: 'Far Mac',
  platform: 'macos',
  accountId: 'owner',
  shared: false,
  online: true,
  capabilities: ['volume']
}

// ---------------------------------------------------------------- today's hub

function todayHub({devices = [], assistance} = {}) {
  const found = {detected: [], discover: rows => (found.detected = rows)}
  const mac = {
    id: 'mac',
    name: 'Test Mac',
    platform: 'macos',
    accountId: 'owner',
    shared: false,
    online: true,
    capabilities: ['note', 'volume'],
    tokenDigest: 'digest-of-a-token'
  }
  return {
    data: {usage: {}, devices: []},
    catalog: {apps: ['Notes', 'Numbers', 'Safari'], shortcuts: ['Morning']},
    identity: () => ({id: 'owner'}),
    devices: () => [mac, ...devices],
    device: () => mac,
    ...(assistance && {assistance}),
    ai: {agentVariants: () => [], agentModel: () => ({})},
    agent: {
      featureRoutes: found,
      scanInstalled: async () => [],
      machines: {chatInventory: () => undefined}
    }
  }
}

// ---------------------------------------------------------------- the three programs, with no process

// What the scan finds: each program, signed in. holds says that it also answers a turn of the owner.
const programsFound = ({holds = false} = {}) =>
  Object.fromEntries(
    PROGRAMS.map(id => [id, {found: true, ready: true, models: [], efforts: [], modes: ['acceptEdits'], holds}])
  )

// A child in memory. A pid above every real one: its group is never there, so no signal reaches anything.
function programs(dir) {
  const children = []
  const spawn = (file, args, options) => {
    const child = Object.assign(new EventEmitter(), {
      pid: 2_147_483_000 + children.length,
      file,
      args,
      options,
      lines: [],
      ended: false,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough()
    })
    let text = ''
    child.stdin.on('data', chunk => {
      text += chunk
      const lines = text.split('\n')
      text = lines.pop()
      for (const line of lines) {
        child.lines.push(line)
        child.onLine?.(line)
      }
    })
    child.say = value => child.stdout.write(JSON.stringify(value) + '\n')
    child.exit = () => {
      if (child.ended) return
      child.ended = true
      child.stdout.end()
      child.emit('exit', 0)
    }
    child.stdin.on('finish', () => child.onEnd?.())
    children.push(child)
    spawn.made?.(child)
    return child
  }
  const find = async id => ({file: dir + '/bin/' + id, script: null, help: id === 'claude' ? ASKS : ''})
  return {children, spawn, find}
}

// ---------------------------------------------------------------- Beam, the helper and the reader's server

// Beams in memory, as hub/engine-beam.js asks it: one attached tab of the agent, and a made-up extension behind it.
function beam() {
  const view = {
    url: shop,
    title: 'Shop',
    private: false,
    revision: 7,
    headings: ['Cart'],
    pageText: ['Two things'],
    controls: [{role: 'button', label: 'Buy', op: 'click', ref: 'ref_buy'}]
  }
  const attached = {key: 'beamtab_1', beam: PROFILE, chat: 'chat_b', controller: 'agent', private: false, view}
  const sent = []
  const beams = {
    sent,
    view,
    tabs: new Map([[attached.key, attached]]),
    links: new Map([[PROFILE, {}]]),
    profiles: {[PROFILE]: {browser: 'chrome', name: 'Work'}},
    detected: () => [{id: 'chrome', name: 'Google Chrome', supported: true}],
    replays: [],
    workflow(id) {
      if (id !== FLOW.id) throw Object.assign(Error('not_found'), {code: 'not_found'})
      return {workflow: FLOW}
    },
    async replay({id, before}) {
      before()
      beams.replays.push(id)
      return {done: true}
    },
    async open() {
      throw Error('no new tab')
    },
    async control() {},
    async action(tab, _chat, {op, ref, value, before}) {
      if (op !== 'inspect') {
        before()
        sent.push({tab: tab.key, op, ref, value})
      }
      return structuredClone(view)
    }
  }
  return beams
}

// The adapter of the native helper: one window of Notes.
function helper() {
  const calls = []
  const window = {
    ok: true,
    application: 'Notes',
    bundle: null,
    scope: 'window_1',
    controls: [{role: 'button', label: 'Save', signature: 'sig_save'}]
  }
  const adapter = async command => {
    calls.push(command.op === 'inspect' ? 'inspect' : 'activate ' + command.signature)
    return command.op === 'inspect' ? structuredClone(window) : {ok: true}
  }
  return Object.assign(adapter, {calls})
}

// ---------------------------------------------------------------- the engine over both sets of ports

// Every AI thinks in Luma's own loop: none of its routes takes a message whole.
const thinking = catalogue => ({
  ...catalogue,
  routes: machine =>
    catalogue.routes(machine).map(route => ({...route, holds: route.holds.filter(one => one !== 'machine-run')}))
})

async function world(
  t,
  {
    thinks = false,
    dir = tempFolder(t),
    tick = clock({at: START}),
    lines = [],
    open = {},
    pages = {},
    devices,
    assistance,
    holds
  } = {}
) {
  const browser = fakeTabs()
  const program = programs(dir)
  const acts = []
  const requests = []
  const found = programsFound({holds})
  const scan = async () => ({programs: found, clients: [], models: [], servers: [], connections: []})
  const hub = todayHub({devices, assistance})
  let send = null
  const presses = new PassThrough()
  const base = providerPorts({clock: tick, fetcher: async () => Response.error(), scan})
  const ports = machinePorts({
    base,
    dir,
    find: program.find,
    open: {
      clock: tick,
      spawn: program.spawn,
      home: dir,
      browser: browser.start,
      serve: browser.serve,
      resolve: async () => '93.0.0.1',
      async request(call) {
        const address = 'https://' + call.host + call.path
        requests.push(address)
        return pages[address] ?? {status: 404, headers: {}}
      },
      async act(request) {
        acts.push(request)
        return {state: 'done', say: 'Done.'}
      },
      ...open
    }
  })
  const made = {dir, hub, metrics: {}, keychain, fetcher: async () => Response.error(), think: null}
  const opened = await openEngine({
    dir,
    made,
    engine: {
      classes: {providers: 'v1', browser: 'v1', chat: 'v1', notes: 'v1'},
      account: ACCOUNT,
      workspace: WORKSPACE,
      program: 'test',
      press: presses,
      doors: ports.doors,
      more: ports.more,
      attach: ports.attach,
      ports: {
        // The link as the host gets it, kept so that a test can ask the machine what it holds.
        link: async given => {
          const made = await ports.link(given)
          send = made.send
          return made
        },
        models: lines.length ? modelPort(lines, {clock: tick}) : base.models,
        catalogue: thinks ? thinking(ports.catalogue) : ports.catalogue,
        products: createProducts({kinds: [...ports.kinds]}),
        web: ports.web,
        clock: tick,
        random: random('machine-ports')
      }
    }
  })
  assert.equal(opened.fault, null)
  let closed = null
  const close = () => (closed ??= opened.close())
  t.after(close)
  const own = opened.host.machine

  // Time stands while work can go on by itself. Only a call that waits on the clock moves it.
  async function done(promise, ms = 120_000) {
    let there = false
    const end = () => (there = true)
    promise.then(end, end)
    for (let passed = 0; ; passed += 100) {
      for (let turn = 0; turn < 40 && !there; turn++) await tick.advance(0)
      if (there) return promise
      assert.ok(passed < ms, 'the door answered')
      await tick.advance(100)
    }
  }
  const call = async (entry, input) => {
    const answer = await done(opened.door.handle({surface: 'app', body: {entry, input}}))
    return answer.value ?? answer.result
  }
  // The owner's press, where the gate asks for one, is a line on the pipe of the app. Then the run is read to its end.
  let keys = 0
  async function start(action, input, more = {}) {
    const key = '4e700000-0000-4000-8000-' + String(++keys).padStart(12, '0')
    const first = await call('start', {action, input, key, ...more})
    if (first.waiting?.for !== 'approval') return first
    const {handoff} = first.waiting
    const {digest} = opened.host.view.handoff(handoff)
    presses.write(JSON.stringify({type: 'press', handoff, digest, decision: 'approve', shown: []}) + '\n')
    return call('inspect', {operation: first.ids.operation, wait: 20})
  }
  const list = () => call('providers.list', {})
  // The owner's yes to a program, as the page makes it.
  async function agree(provider) {
    const listed = (await list()).machines[0].providers.find(each => each.provider === provider)
    await call('providers.choose', {
      name: `providers.consent.${own}.${provider}`,
      value: {name: listed.label, to: listed.to}
    })
    await tick.advance(0)
  }
  return {
    dir,
    tick,
    opened,
    close,
    ports,
    base,
    made,
    own,
    browser,
    program,
    found,
    acts,
    requests,
    send: (...args) => send(...args),
    call,
    start,
    list,
    agree,
    done
  }
}

const click = [{op: 'click', role: 'button', name: 'Buy'}]
const outcome = result => [result.state, result.proof, result.problem]
const values = result => result.data.map(item => item.value)

// A file of a chat, as the table files holds it.
async function fileOf(w, id, name, text) {
  const row = {
    kind: 'file',
    id,
    revision: 1,
    title: name,
    account: ACCOUNT,
    workspace: WORKSPACE,
    author: {kind: 'owner', id: ACCOUNT, label: 'none'},
    draftedBy: null,
    withheld: false,
    restrictedTo: 'none',
    draftOf: 'none',
    ownerOfChat: 'none',
    universe: 'none',
    status: 'known',
    operation: null,
    digest: null,
    body: {chat: 'chat_1', name, text, sha: 'sha256:' + createHash('sha256').update(text).digest('hex')}
  }
  const kept = await w.opened.host.parts.journal.transact(() => ({changes: [{table: 'files', id, value: row}]}), {
    flush: true,
    lane: 'owner'
  })
  assert.notEqual(kept?.ok, false)
}

// claude as a child: it answers the goal with one result and goes.
const reports = text => child => {
  child.onLine = () => {
    child.say({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: text,
      usage: {input_tokens: 3, output_tokens: 1}
    })
    child.exit()
  }
}

test('openEngine with these ports, the three fake programs, a made-up extension, helper and tab: each action of the table goes through the door to a receipt, and each read gives its data, files.read, data.query, apps.search, shortcuts.list and browser.list among them', async t => {
  const extension = beam(),
    native = helper(),
    tick = clock({at: START})
  const screen = desktop(Assistance, {time: tick})
  const w = await world(t, {tick, open: {beams: extension, helper: native}, assistance: screen.assist})
  const {own: machine} = w
  await w.tick.advance(100)
  // The three programs are found, and the owner says yes to one.
  assert.deepEqual(
    (await w.list()).machines[0].providers.filter(row => row.type === 'cli').map(row => row.provider),
    PROGRAMS
  )
  await w.agree('claude')
  await fileOf(w, 'file_1', 'list.csv', 'name,n\na,1\nb,2\n')
  const tab = await w.call('browser.open', {address: shop})
  const [page] = w.browser.pages
  page.state.controls.add('Buy')

  // The reads of the coordinator.
  const file = await w.start('files.read', {chat: 'chat_1', file: 'file_1'})
  assert.deepEqual(outcome(file), ['done', 'read_back', null])
  assert.deepEqual(values(file), [{name: 'list.csv', text: 'name,n\na,1\nb,2\n'}])
  const rows = await w.start('data.query', {chat: 'chat_1', file: 'file_1'})
  assert.deepEqual(outcome(rows), ['done', 'read_back', null])
  assert.deepEqual(values(rows), [
    {name: 'a', n: '1'},
    {name: 'b', n: '2'}
  ])
  const apps = await w.start('apps.search', {machine, text: 'n'})
  assert.deepEqual(outcome(apps), ['done', 'read_back', null])
  assert.deepEqual(values(apps), [{name: 'Notes'}, {name: 'Numbers'}])
  const shortcuts = await w.start('shortcuts.list', {machine})
  assert.deepEqual(outcome(shortcuts), ['done', 'read_back', null])
  assert.deepEqual(values(shortcuts), [{name: 'Morning'}])
  const listed = await w.start('browser.list', {machine})
  assert.deepEqual(outcome(listed), ['done', 'read_back', null])
  assert.deepEqual(values(listed), [
    {tab: tab.tab, revision: 1, address: shop},
    {tab: 'beamtab_1', beam: 'Work', address: shop}
  ])

  // The tab of Luma's own browser.
  const read = await w.start('browser.read', {machine, tab: tab.tab, address: shop})
  assert.deepEqual(outcome(read), ['done', 'read_back', null])
  assert.deepEqual(values(read), [{address: shop, text: 'Cart\nYour cart', title: 'Cart'}])
  assert.ok(read.ids.receipt)
  const acted = await w.start('browser.act', {
    machine,
    tab: tab.tab,
    revision: tab.revision,
    address: shop,
    goal: 'Buy it',
    steps: click
  })
  assert.deepEqual(outcome(acted), ['done', 'dispatched', null])
  assert.ok(acted.ids.receipt)
  assert.deepEqual(page.state.log, ['click Buy'])

  // The attached tab of Beam, through the made-up extension.
  const seen = await w.start('beam.read', {machine, tab: 'beamtab_1', address: shop})
  assert.deepEqual(outcome(seen), ['done', 'read_back', null])
  assert.equal(seen.data[0].value.title, 'Shop')
  assert.deepEqual(seen.data[0].value.controls, [{label: 'Buy', role: 'button'}])
  const beamed = await w.start('beam.act', {machine, tab: 'beamtab_1', address: shop, goal: 'Buy it', steps: click})
  assert.deepEqual(outcome(beamed), ['done', 'dispatched', null])
  assert.ok(beamed.ids.receipt)
  assert.deepEqual(extension.sent, [{tab: 'beamtab_1', op: 'click', ref: 'ref_buy', value: undefined}])
  const replayed = await w.start('beam.replay', {
    machine,
    tab: 'new',
    workflow: FLOW.id,
    revision: FLOW.revision,
    address: shop,
    from: 0
  })
  assert.deepEqual(outcome(replayed), ['done', 'dispatched', null])
  assert.deepEqual(extension.replays, [FLOW.id])

  // The app in front, through the made-up helper.
  const window = await w.start('desktop.inspect', {machine, application: 'Notes'})
  assert.deepEqual(outcome(window), ['done', 'read_back', null])
  assert.equal(window.data[0].value.application, 'Notes')
  const pressed = await w.start('desktop.activate', {
    machine,
    application: 'Notes',
    goal: 'Save it',
    steps: [{role: 'button', name: 'Save'}]
  })
  assert.deepEqual(outcome(pressed), ['done', 'dispatched', null])
  assert.ok(pressed.ids.receipt)
  assert.deepEqual(native.calls, ['inspect', 'inspect', 'activate sig_save', 'inspect'])

  // A device action, by the way that the test handed in.
  const volume = await w.start('devices.run.volume', {machine, action: 'volume', level: 30})
  assert.deepEqual(outcome(volume), ['done', 'dispatched', null])
  assert.ok(volume.ids.receipt)
  assert.deepEqual(w.acts, [{machine, action: 'volume', level: 30, operation: w.acts[0].operation}])

  // A task of a program: one child, the goal on its input and never among its arguments.
  w.program.spawn.made = reports('Tidied.')
  const task = await w.start('tasks.run', {machine, provider: 'claude', goal: 'Tidy the folder'})
  assert.deepEqual(outcome(task), ['reported', 'reported_by_provider', null])
  assert.deepEqual(values(task), ['Tidied.'])
  assert.ok(task.ids.receipt)
  const [child] = w.program.children
  assert.equal(w.program.children.length, 1)
  assert.equal(child.file, w.dir + '/bin/claude')
  assert.ok(!child.args.join(' ').includes('Tidy'))
  assert.match(child.lines[0], /Tidy the folder/)

  // screens.control of this Mac's own app is done where the owner has screen access.
  const connected = await w.start('screens.control', {machine})
  assert.deepEqual(outcome(connected), ['done', 'read_back', null])
  // Without it the work holds for a person, by design: the session says so, and a stop ends it.
  screen.revoke()
  const held = await w.start('screens.control', {machine}, {wait: 1})
  assert.equal(held.state, 'running')
  await w.tick.advance(600)
  const {sessions} = await w.call('browser.sessions', {run: held.ids.run})
  assert.deepEqual(
    sessions.map(view => [view.kind, view.state, view.reason]),
    [['screen', 'held', 'person_step']]
  )
  await w.call('stop', {operation: held.ids.operation})
  await w.tick.advance(1000)
  assert.equal(w.opened.host.view.run(held.ids.run).state, 'stopped')
})

test('another machine gives machine_offline, and nothing is started here in its place', async t => {
  const extension = beam(),
    native = helper()
  const w = await world(t, {open: {beams: extension, helper: native}, devices: [FAR]})
  await w.tick.advance(100)
  await w.agree('claude')
  const machine = FAR.id
  assert.ok(w.base.catalogue.machine(machine))

  const volume = await w.start('devices.run.volume', {machine, action: 'volume', level: 30})
  // A command that got no reply is not known to have run, and is not sent again. Here it reached nobody.
  assert.notEqual(volume.state, 'done')
  assert.equal(volume.ids.receipt, null)
  // A read on that machine, through the link and from what the machine has told.
  const window = await w.start('desktop.inspect', {machine, application: 'Notes'})
  assert.deepEqual([window.state, window.problem], ['blocked', 'machine_offline'])
  const seen = await w.start('beam.read', {machine, tab: 'beamtab_1', address: shop})
  assert.deepEqual([seen.state, seen.problem], ['blocked', 'machine_offline'])
  const apps = await w.start('apps.search', {machine, text: 'n'})
  assert.equal(apps.problem, 'machine_offline')
  const open = await w.start('browser.list', {machine})
  assert.equal(open.problem, 'machine_offline')
  const pressed = await w.start('desktop.activate', {
    machine,
    application: 'Notes',
    goal: 'Save it',
    steps: [{role: 'button', name: 'Save'}]
  })
  assert.notEqual(pressed.state, 'done')
  assert.equal(pressed.ids.receipt, null)

  assert.deepEqual(w.acts, [])
  assert.deepEqual(native.calls, [])
  assert.deepEqual(extension.sent, [])
  assert.equal(w.program.children.length, 0)
  assert.equal(w.browser.starts(), 0)
})

const GATED = 'https://club.example.com/members'
const use = (name, input) => ({name, input})
const uses = (...list) => ({use: list})
const lookTool = id => use('look_up', {kind: 'tool', id})
const texts = request => request.parts.map(part => part.text).join('\n')

test('a link that the reader calls gated and that stands open in a tab of the owner: the model of the test finds the tab by browser.list and reads it by browser.read, once, and the reader is not asked again', async t => {
  let machine
  // The model knows the tab only from what browser.list gave it.
  const readTab = request => {
    const [tab] = /tab_[0-9a-f-]{36}/.exec(texts(request)) ?? []
    assert.ok(tab, 'browser.list named the tab')
    return uses(use('browser_read', {machine, tab, address: GATED}))
  }
  const says = request => ({text: /Members only/.test(texts(request)) ? 'It says: Members only.' : 'Not read.'})
  const w = await world(t, {
    holds: true,
    thinks: true,
    pages: {[GATED]: {status: 403, headers: {}}},
    lines: [
      uses(lookTool('web.read'), lookTool('browser.list'), lookTool('browser.read')),
      uses(use('web_read', {address: GATED})),
      () => uses(use('browser_list', {machine})),
      readTab,
      says
    ]
  })
  machine = w.own
  await w.tick.advance(100)
  await w.agree('claude')
  await w.call('providers.choose', {
    name: 'route.role.reasoning-only',
    value: {machine, provider: 'claude', model: null, effort: null, mode: null}
  })
  // The owner is signed in there, in a tab of the browser that Luma runs.
  await w.call('browser.open', {address: GATED})
  w.browser.pages[0].state.text = 'Members only'

  const answer = await w.start('luma.ask', {text: 'Read ' + GATED + ' please.'})
  assert.equal(answer.state, 'done', answer.problem)
  assert.deepEqual(
    answer.steps.map(step => [step.action, step.state, step.problem]),
    [
      ['luma.ask', 'done', null],
      ['web.read', 'blocked', 'target_not_granted'],
      ['browser.list', 'done', null],
      ['browser.read', 'done', null]
    ]
  )
  assert.equal(answer.data.find(item => item.kind === 'answer').value, 'It says: Members only.')
  assert.deepEqual(w.requests, [GATED])
})

test("a program that can hand on its questions: providers.list says asks true, its route keeps bridge false, relaysPrompts false and reportedMode null, and its LAUNCH has bridge 'none'", async t => {
  const w = await world(t)
  await w.tick.advance(100)
  await w.agree('claude')
  // The catalogue tells of a change, and each program with a yes is asked once what it can do.
  w.found.claude = {...w.found.claude, models: ['m-2']}
  await w.base.catalogue.refresh(w.own)
  await w.tick.advance(100)

  const programs = (await w.list()).machines[0].providers.filter(row => row.type === 'cli')
  assert.deepEqual(
    programs.map(row => [row.provider, row.asks]),
    [
      ['codex', null],
      ['claude', true],
      ['gemini-cli', null]
    ]
  )
  const route = w.base.catalogue.routes(w.own).find(each => each.provider === 'claude')
  assert.deepEqual([route.bridge, route.relaysPrompts, route.reportedMode], [false, false, null])

  w.program.spawn.made = reports('Done.')
  const task = await w.start('tasks.run', {machine: w.own, provider: 'claude', goal: 'Tidy the folder'})
  assert.equal(task.state, 'reported', task.problem)
  const {view} = w.opened.host
  const [{launch}] = view.run(task.ids.run).launches.map(id => view.launch(id))
  assert.equal(launch.bridge, 'none')
  // It asks over its own stream, and no bridge of Luma is handed to it.
  assert.ok(w.program.children[0].args.includes('--permission-prompts'))
})

// A clock that counts what wakes after `shut` was set.
function watched() {
  const base = clock({at: START})
  const seen = {shut: false, woke: 0}
  return Object.assign(seen, {
    ...base,
    sleep: (ms, signal) =>
      base.sleep(ms, signal).then(() => {
        if (seen.shut && !signal?.aborted) seen.woke++
      }),
    every: (ms, fn) =>
      base.every(ms, () => {
        if (seen.shut) seen.woke++
        return fn()
      })
  })
}

test('with it close leaves no process, no tab, no timer and no open file', async t => {
  const tick = watched()
  const w = await world(t, {tick})
  await w.tick.advance(100)
  await w.agree('claude')
  await w.call('browser.open', {address: shop})
  // A program that works on: it goes only when it is told to stop, or when its input ends.
  w.program.spawn.made = child => {
    child.onLine = line => {
      if (line.includes('interrupt')) child.exit()
    }
    child.onEnd = () => child.exit()
  }
  const task = await w.start('tasks.run', {machine: w.own, provider: 'claude', goal: 'Tidy the folder'}, {wait: 1})
  assert.equal(task.state, 'running')
  const [child] = w.program.children
  assert.equal(child.ended, false)
  const [browser] = w.browser.browsers
  assert.equal(browser.closed, false)

  await w.done(w.close())
  assert.equal(child.ended, true)
  assert.equal(browser.closed, true)
  assert.equal(w.browser.pages[0].state.closed, true)
  assert.equal(w.made.hub.beamFlows, null)
  tick.shut = true
  await tick.advance(3_600_000)
  assert.equal(tick.woke, 0)

  // The one-writer lock of the machine's own store is free: a second start over the same folder opens it.
  assert.ok(existsSync(join(w.dir, 'engine', 'machine.db')))
  const again = await world(t, {dir: w.dir, tick: clock({at: START + 3_700_000})})
  await again.tick.advance(100)
  const apps = await again.start('apps.search', {machine: again.own, text: 'notes'})
  assert.deepEqual(values(apps), [{name: 'Notes'}])
  assert.equal(again.own, w.own)
})

test('a beam.act before hub.beams is there is refused with unsupported and reserves nothing, and one after it is there reaches the made-up extension', async t => {
  const w = await world(t)
  await w.tick.advance(100)
  assert.equal(w.made.hub.beams, undefined)
  const input = {machine: w.own, tab: 'beamtab_1', address: shop, goal: 'Buy it', steps: click}

  const early = await w.start('beam.act', input)
  assert.deepEqual([early.state, early.problem], ['blocked', 'unsupported'])
  const asked = await w.send(w.own, {id: 'msg_1', op: 'lookup', body: {operation: early.ids.operation}})
  assert.equal(asked.found, 'none')

  // Today's hub makes it after the port listens.
  const extension = beam()
  w.made.hub.beams = extension
  const late = await w.start('beam.act', input)
  assert.deepEqual(outcome(late), ['done', 'dispatched', null])
  assert.deepEqual(extension.sent, [{tab: 'beamtab_1', op: 'click', ref: 'ref_buy', value: undefined}])
})

// ---------------------------------------------------------------- a paired phone, which today's hub alone reaches

const POCKET = {
  id: 'device_phone',
  name: 'Pocket',
  platform: 'ios',
  accountId: 'owner',
  shared: false,
  online: true,
  capabilities: ['open_url', 'ask_ai', 'volume'],
  mobileAI: {apple: true}
}

// The phone takes a job at once and answers it with the words of the test.
async function withPhone(t, words = 'Opened.') {
  const jobs = []
  const w = await world(t, {devices: [POCKET], open: {act: undefined}})
  // The paired devices, as the hub keeps them.
  w.made.hub.data.devices.push(POCKET)
  Object.assign(w.made.hub, {
    device: id => (id === POCKET.id ? POCKET : w.made.hub.devices()[0]),
    enqueue(_self, device, _message, proposal) {
      const job = {id: 'job_' + jobs.length, target: device.id, ...proposal, status: 'pending', result: ''}
      jobs.push(job)
      return {job}
    },
    async runAuthorized(_self, _device, job) {
      Object.assign(job, {status: 'done', result: words})
    }
  })
  return {w, jobs}
}

test('open_url on a paired phone ends done after its receipt, and a second do of the operation sends nothing', async t => {
  const {w, jobs} = await withPhone(t)
  const machine = POCKET.id
  const done = await w.start('devices.run.open_url', {machine, action: 'open_url', address: 'https://example.com/a'})
  assert.deepEqual(outcome(done), ['done', 'dispatched', null])
  const again = await w.start(
    'devices.run.open_url',
    {machine, action: 'open_url', address: 'https://example.com/a'},
    {
      key: '4e700000-0000-4000-8000-000000000001'
    }
  )
  assert.equal(again.ids.operation, done.ids.operation)
  assert.equal(jobs.length, 1)
})

test("ask_ai on a paired phone brings the phone's words into the step", async t => {
  const {w} = await withPhone(t, 'Paris.')
  const done = await w.start('devices.run.ask_ai', {machine: POCKET.id, action: 'ask_ai', text: 'capital of France'})
  assert.equal(done.state, 'done', done.problem)
  assert.deepEqual(values(done), [{text: 'Paris.'}])
})
