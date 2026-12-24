// Contract 5.19, PUT TOGETHER: what hub/machine-ports.js makes of today's hub for the engine, and the way live of
// Contract 5.1. Today's hub, Beam, the browser and the device actions are doubles in memory.
import assert from 'node:assert/strict'
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {test} from 'node:test'
import {Beams} from '../../hub/beam.js'
import {openEngine} from '../../hub/cutover.js'
import {createProducts} from '../../hub/engine-products.js'
import {hostSecrets} from '../../hub/host-secrets.js'
import {machineDoors} from '../../hub/machine-doors.js'
import {machinePorts} from '../../hub/machine-ports.js'
import {desktop, mobile} from '../../hub/planner.js'
import {eligible, matchesIntent} from '../../hub/requests.js'
import {createSessions} from '../../hub/run-session.js'
import {clock, random} from '../support/clock.js'
import {createHarness} from '../support/gate.js'
import {fakeTabs, shop} from '../support/tab.js'
import {tempFolder} from '../support/temp.js'

const ACCOUNT = '11111111-1111-4111-8111-111111111111',
  WORKSPACE = '22222222-2222-4222-8222-222222222222'
const START = 1_800_000_000_000
const OWN = 'machine_own'

// ---------------------------------------------------------------- doubles

// What providerPorts would give, with the machines of the test in its catalogue.
function base(machines = {}) {
  return {
    catalogue: {
      routes: () => [],
      list: () => Object.keys(machines),
      machine: id => machines[id] ?? null,
      consented: () => false,
      installed: () => ({ok: false, reason: null}),
      on: () => () => {}
    },
    doors: {
      'providers.list': Object.freeze({
        read: true,
        long: false,
        through: null,
        lane: () => null,
        run: async () => ({own: OWN, machines: []})
      })
    },
    attach: async () => ({close: async () => {}})
  }
}

// The devices of today's hub as hub.device() gives them: with the apps and browsers of their catalog.
const mac = {
  id: 'mac',
  name: 'Studio Mac',
  platform: 'macos',
  accountId: 'owner',
  shared: false,
  online: true,
  capabilities: desktop,
  apps: ['Notes', 'Calculator'],
  browsers: ['Safari', 'Google Chrome']
}
const lent = {...mac, id: 'device_lent', name: 'Lent Mac', shared: true}
const page = {...mac, id: 'device_web', name: 'Web page', platform: 'web', capabilities: ['note']}
const phone = {
  id: 'device_phone',
  name: 'Pocket',
  platform: 'ios',
  accountId: 'owner',
  shared: false,
  online: true,
  capabilities: mobile,
  mobileAI: {apple: true}
}
const devices = [mac, lent, page, phone]

function todayHub(more = {}) {
  return {
    data: {},
    devices: () => devices,
    device(id) {
      const found = devices.find(device => device.id === id)
      if (!found) throw new Error('Machine not found.')
      return found
    },
    ...more
  }
}

// A host as far as attach reads it. The machine of the host is today's 'mac'.
const standIn = () => ({
  machine: OWN,
  view: {rows: () => [], row: () => null},
  epoch: () => 1,
  inside: {account: ACCOUNT, workspace: WORKSPACE}
})

// The ports with the host's part done by hand, so that the test holds the link and says what may run.
async function byHand(t, {hub = todayHub(), may = () => ({ok: true}), open = {}} = {}) {
  const dir = tempFolder(t)
  const tick = clock({at: START})
  const browser = fakeTabs()
  const ports = machinePorts({
    base: base(),
    dir,
    open: {clock: tick, browser: browser.start, serve: browser.serve, resolve: async () => '93.184.216.34', ...open}
  })
  const link = await ports.link({
    machine: OWN,
    program: 'test',
    secret: async () => Buffer.alloc(32, 7),
    epoch: 1,
    made: false,
    may
  })
  const attached = await ports.attach({host: standIn(), made: {dir, hub}})
  t.after(async () => {
    await attached.close()
    await link.close()
  })
  return {dir, tick, browser, ports, link}
}

const owner = {
  kind: 'coordinator',
  id: 'surface_app',
  account: {id: ACCOUNT, standing: 'owner'},
  workspace: WORKSPACE,
  machine: OWN,
  grant: 'none',
  origin: 'none'
}
const channel = {via: 'app', handle: null}

// A host of the engine over a folder of the test, with the doors that the test hands in.
async function hosted(t, engine) {
  const dir = tempFolder(t)
  const tick = clock({at: START})
  const given = engine({dir, tick})
  const opened = await openEngine({
    dir,
    made: given.made ?? {dir, hub: todayHub()},
    engine: {
      classes: {browser: 'v1'},
      account: ACCOUNT,
      workspace: WORKSPACE,
      program: 'test',
      secrets: hostSecrets({dir, wrapKey: random('wrap')(32)}),
      ...given.engine,
      ports: {products: {}, clock: tick, random: random('machine-ports'), ...given.engine.ports}
    }
  })
  t.after(() => opened.close())
  const call = async (entry, input) => (await opened.door.handle({surface: 'app', body: {entry, input}})).value
  return {dir, tick, opened, call}
}

// The engine with the ports of this machine, as the caller of start() puts them together.
function withPorts(t, {machines, hub, open} = {}) {
  let ports
  return hosted(t, ({dir, tick}) => {
    ports = machinePorts({base: base(machines), dir, open: {clock: tick, ...open}})
    return {
      made: {dir, hub: hub ?? todayHub()},
      engine: {
        doors: ports.doors,
        more: ports.more,
        attach: ports.attach,
        ports: {
          link: ports.link,
          catalogue: ports.catalogue,
          products: createProducts({kinds: ports.kinds}),
          web: ports.web
        }
      }
    }
  }).then(h => ({...h, ports}))
}

// ---------------------------------------------------------------- the way live

test('browser.control through live writes nothing: the store has the bytes of before. An entry of another name with live is refused at the start', async t => {
  let ids = 0,
    taken = 0
  let sessions
  const h = await hosted(t, ({tick}) => {
    sessions = createSessions({clock: tick, newId: prefix => prefix + ++ids})
    return {engine: {doors: machineDoors({sessions, tabs: () => null})}}
  })
  assert.equal(h.opened.fault, null)
  sessions.begin({
    operation: 'op_1',
    run: 'run_1',
    step: 0,
    account: ACCOUNT,
    workspace: WORKSPACE,
    kind: 'tab',
    target: {machine: OWN, title: 'Browser', place: 'https://shop.example.com', profile: null, tab: 'tab_1'},
    count: 1,
    asks: false,
    hooks: {
      takeover() {
        taken++
        return {ok: true}
      },
      handback: () => ({ok: true}),
      frame: null,
      input: null,
      private: null,
      allowed: () => null
    }
  })
  const {sessions: seen} = await h.call('browser.sessions', {})
  const file = join(h.dir, 'engine', 'engine.db')
  const before = readFileSync(file)
  const answer = await h.call('browser.control', {session: seen[0].id, revision: seen[0].revision, op: 'take_over'})
  assert.equal(answer.view.state, 'yours')
  assert.equal(taken, 1)
  assert.deepEqual(readFileSync(file), before)
  assert.deepEqual(h.opened.door.traits({entry: 'browser.control', input: {}}), {read: false, lane: null, long: false})

  // The way live is that of the four entries of the browser and of no other.
  const other = Object.freeze({read: false, long: false, through: 'live', lane: () => null, run: async () => ({})})
  await assert.rejects(
    openEngine({
      dir: tempFolder(t),
      engine: {
        classes: {browser: 'v1'},
        account: ACCOUNT,
        workspace: WORKSPACE,
        program: 'test',
        doors: {'notes.live': other},
        ports: {}
      }
    }),
    {code: 'invalid_input'}
  )
})

// ---------------------------------------------------------------- references

const reference = (kind, more) => ({
  v: 1,
  kind,
  workspace: null,
  id: null,
  universe: null,
  revision: null,
  sub: null,
  label: null,
  ...more
})

test('a machine and a Beam are found as references by name, two of one name are ambiguous, and one of another account is not_found', async t => {
  const machine = (name, account = ACCOUNT) => ({name, account, seenAt: START})
  const beams = {
    profiles: {beam_1: {name: 'Work Chrome'}, beam_2: {name: 'Pair'}, beam_3: {name: 'Pair'}},
    tabs: new Map(),
    links: new Map()
  }
  const h = await withPorts(t, {
    machines: {
      desk_1: machine('Studio'),
      desk_2: machine('Twin'),
      desk_3: machine('Twin'),
      desk_4: machine('Guest', 'account_other')
    },
    open: {beams}
  })
  const resolve = (kind, more) => h.call('references.resolve', {reference: reference(kind, more)})

  const studio = await resolve('machine', {label: 'Studio'})
  assert.equal(studio.state, 'ok')
  assert.deepEqual(
    [studio.item.reference.kind, studio.item.reference.id, studio.item.reference.workspace, studio.item.title],
    ['machine', 'desk_1', WORKSPACE, 'Studio']
  )
  assert.equal((await resolve('machine', {id: 'desk_3'})).item.title, 'Twin')
  const twins = await resolve('machine', {label: 'Twin'})
  assert.deepEqual(
    [twins.state, twins.item, twins.candidates.map(one => one.reference.id)],
    ['ambiguous', null, ['desk_2', 'desk_3']]
  )
  assert.deepEqual(await resolve('machine', {label: 'Guest'}), {state: 'not_found', item: null, candidates: []})
  assert.equal((await resolve('machine', {id: 'desk_4'})).state, 'not_found')
  assert.equal((await resolve('machine', {label: 'Studio', workspace: 'ws_other'})).state, 'not_found')

  const work = await resolve('beam', {label: 'Work Chrome'})
  assert.deepEqual([work.state, work.item.reference.id], ['ok', 'beam_1'])
  assert.equal((await resolve('beam', {label: 'Pair'})).state, 'ambiguous')
  assert.equal((await resolve('beam', {label: 'Nowhere'})).state, 'not_found')

  const found = await h.call('references.search', {query: 'tw', kinds: ['machine', 'beam']})
  assert.deepEqual(
    found.items.map(one => one.reference.id),
    ['desk_2', 'desk_3']
  )
})

// ---------------------------------------------------------------- the recordings of Beam

test('with the class browser at v1 the op saveWorkflow writes one row of the store, list shows it, delete takes it away, and luma.json keeps its bytes', async t => {
  const home = tempFolder(t)
  mkdirSync(join(home, 'apps', 'Google Chrome.app'), {recursive: true})
  const file = join(home, 'luma.json')
  const hub = todayHub({
    data: {beams: {}, devices: []},
    identity: () => ({id: 'owner'}),
    save() {
      writeFileSync(file, JSON.stringify(this.data))
    }
  })
  hub.save()
  const beam = new Beams(hub, home, {
    home,
    location: join(home, 'apps'),
    platform: 'darwin',
    now: () => START,
    launch() {}
  })
  hub.beams = beam
  const ask = data => beam.handle('mac', data, {local: true})

  // Before attach there is no store to save into.
  await assert.rejects(ask({op: 'saveWorkflow', name: 'Early', url: shop, steps: [{op: 'manual', label: 'Sign in'}]}), {
    code: 'coordinator_offline'
  })

  const h = await withPorts(t, {hub})
  const flows = () =>
    h.opened.host.view
      .rows('texts')
      .filter(row => row.id.startsWith('text_flow_'))
      .map(row => row.id)
  const before = readFileSync(file)
  const {workflow} = await ask({
    op: 'saveWorkflow',
    name: 'Look up',
    url: shop,
    steps: [{op: 'click', role: 'button', label: 'Show results'}]
  })
  assert.deepEqual(flows(), ['text_flow_' + workflow.id])
  assert.deepEqual(h.opened.host.view.row('texts', 'text_flow_' + workflow.id).author, {
    kind: 'owner',
    id: ACCOUNT,
    label: 'none'
  })
  const chat = '33333333-3333-4333-8333-333333333333'
  assert.deepEqual((await ask({op: 'list', chat})).workflows, [{id: workflow.id, name: 'Look up', revision: 1}])
  assert.deepEqual(await ask({op: 'delete', id: workflow.id, revision: 1}), {deleted: workflow.id})
  assert.deepEqual(flows(), [])
  assert.deepEqual((await ask({op: 'list', chat})).workflows, [])
  assert.deepEqual(readFileSync(file), before)

  // close takes the port away again.
  await h.opened.close()
  assert.equal(hub.beamFlows, null)
})

// ---------------------------------------------------------------- today's rules, asked by the catalogue

// Each action with the words that today's planner reads as exactly that input.
const said = [
  ['devices.run.timer', 'set a timer for 5 minutes', {seconds: 300}],
  ['devices.run.launch', 'open Notes', {app: 'Notes'}],
  ['devices.run.volume', 'set volume to 30%', {level: 30}],
  ['devices.run.window', 'tile window left', {position: 'left'}],
  ['devices.run.open_url', 'open https://example.com/docs', {address: 'https://example.com/docs'}],
  ['devices.run.open_url', 'open github.com', {address: 'https://github.com/'}],
  ['devices.run.browse', 'open github.com in Safari', {app: 'Safari', address: 'https://github.com/'}],
  ['devices.run.maps', 'map Kyoto Station', {text: 'Kyoto Station'}],
  ['devices.run.note', 'note buy coffee', {text: 'buy coffee'}]
]
// Today's value of each, as the row's input says it.
const value = (action, input) =>
  ({
    'devices.run.timer': String(input.seconds),
    'devices.run.volume': String(input.level),
    'devices.run.launch': input.app,
    'devices.run.window': input.position,
    'devices.run.open_url': input.address,
    'devices.run.browse': JSON.stringify({browser: input.app, url: input.address})
  })[action] ?? input.text
const proposal = (action, input) => ({action: action.slice('devices.run.'.length), value: value(action, input)})

test("saysExactly gives today's answer for each action over the same made-up machines, a site by its name among them. Another value, a shared machine, a missing app, a prompt reference, a note with other words or a title of the model's own: false. Before attach: false", async t => {
  const timer = {machine: OWN, words: 'set a timer for 5 minutes', action: 'devices.run.timer', input: {seconds: 300}}
  const early = machinePorts({base: base(), dir: tempFolder(t), open: {clock: clock({at: START})}})
  assert.equal(early.catalogue.saysExactly(timer), false)

  const {ports} = await byHand(t)
  const says = ports.catalogue.saysExactly
  const today = (action, words, input) =>
    matchesIntent(words, proposal(action, input), mac, devices) && eligible(mac, proposal(action, input))
  const answers = said.map(([action, words, input]) => [action, words, says({machine: OWN, words, action, input})])
  assert.deepEqual(
    answers,
    said.map(([action, words, input]) => [action, words, today(action, words, input)])
  )
  // The rule is not empty: the plain ones are a yes, the site by its name among them.
  assert.deepEqual(
    answers.map(([, , answer]) => answer),
    said.map(() => true)
  )

  assert.equal(says({...timer, input: {seconds: 600}}), false)
  assert.equal(says({...timer, machine: 'device_lent'}), false)
  assert.equal(
    says({machine: OWN, words: 'open Numbers', action: 'devices.run.launch', input: {app: 'Numbers'}}),
    false
  )
  const marker = '@Note[Shopping list] →'
  assert.equal(
    says({...timer, words: 'set a timer for 5 minutes ' + marker.slice(0, -2) + '\n\n---\n' + marker}),
    false
  )
  // Words that name another machine do not stay on this one.
  assert.equal(says({...timer, words: 'on Pocket, set a timer for 5 minutes'}), false)

  const note = {machine: OWN, words: 'note buy coffee', action: 'notes.draft.new'}
  assert.equal(says({...note, input: {title: 'buy coffee'}}), true)
  assert.equal(says({...note, input: {title: ' buy ', content: 'buy coffee '}}), true)
  assert.equal(says({...note, input: {title: 'buy coffee', content: 'buy coffee'}}), true)
  assert.equal(says({...note, input: {title: 'buy coffee', content: 'buy tea'}}), false)
  assert.equal(says({...note, input: {title: 'Shopping', content: 'buy coffee'}}), false)
  assert.equal(says({...note, input: {title: 'buy'}}), false)
  assert.equal(says({...note, words: 'tell me about coffee', input: {title: 'buy coffee'}}), false)
})

test("allows gives today's answer of eligible with direct for each action on an own, a shared and a web machine and on a phone, saysExactly takes clipboard, reminder and ask_ai with direct alone, and both are false before attach", async t => {
  const copy = {machine: OWN, action: 'devices.run.clipboard', input: {text: 'hello'}}
  const early = machinePorts({base: base(), dir: tempFolder(t), open: {clock: clock({at: START})}})
  assert.equal(early.catalogue.allows(copy), false)
  assert.equal(early.catalogue.saysExactly({...copy, words: 'copy hello', direct: true}), false)

  const {ports} = await byHand(t)
  const {allows, saysExactly} = ports.catalogue
  const each = [
    ...said.map(([action, , input]) => [action, input]),
    ['devices.run.clipboard', {text: 'hello'}],
    ['devices.run.reminder', {text: 'call Sam'}],
    ['devices.run.ask_ai', {text: 'what is the capital of France'}],
    ['devices.run.shortcut', {name: 'Morning'}]
  ]
  const on = (machine, device) => [
    each.map(([action, input]) => allows({machine, action, input})),
    each.map(([action, input]) => eligible(device, proposal(action, input), true))
  ]
  const own = on(OWN, mac)
  assert.deepEqual(own[0], own[1])
  // On the own Mac all of the plain ones and the clipboard may run with no review, and a Shortcut never.
  assert.deepEqual(own[0], [...said.map(() => true), true, false, false, false])
  const shared = on('device_lent', lent)
  assert.deepEqual(shared[0], shared[1])
  assert.deepEqual(
    shared[0],
    each.map(() => false)
  )
  const web = on('device_web', page)
  assert.deepEqual(web[0], web[1])
  assert.deepEqual(
    web[0],
    each.map(() => false)
  )
  const pocket = on('device_phone', phone)
  assert.deepEqual(pocket[0], pocket[1])
  assert.equal(allows({machine: 'device_phone', action: 'devices.run.reminder', input: {text: 'call Sam'}}), true)
  assert.equal(
    allows({machine: 'device_phone', action: 'devices.run.ask_ai', input: {text: 'what is the capital of France'}}),
    true
  )
  assert.equal(allows({machine: 'device_gone', action: 'devices.run.timer', input: {seconds: 60}}), false)
  assert.equal(allows({machine: OWN, action: 'notes.draft.new', input: {title: 'x'}}), false)

  const direct = [
    [OWN, 'copy hello', 'devices.run.clipboard', {text: 'hello'}],
    ['device_phone', 'remind me to call Sam', 'devices.run.reminder', {text: 'call Sam'}],
    [
      'device_phone',
      'ask device ai what is the capital of France',
      'devices.run.ask_ai',
      {text: 'what is the capital of France'}
    ]
  ]
  assert.deepEqual(
    direct.map(([machine, words, action, input]) => saysExactly({machine, words, action, input})),
    [false, false, false]
  )
  assert.deepEqual(
    direct.map(([machine, words, action, input]) => saysExactly({machine, words, action, input, direct: true})),
    [true, true, true]
  )
})

// ---------------------------------------------------------------- what is open

const click = name => ({op: 'click', role: 'button', name})

test('open gives no tab of another workspace, none that the person has in hand and none that was made private, also after its task has ended', async t => {
  let stopped = false
  const h = await byHand(t, {may: () => (stopped ? {ok: false, state: 'stopped', code: 'stopped'} : {ok: true})})
  const {doors, kinds} = h.ports
  const door = (entry, input, requester = owner) => doors[entry].run({input, requester, channel})
  const list = (requester = owner) =>
    kinds[1]
      .read(null, {action: 'browser.list', input: {machine: OWN}, requester})
      .data.filter(item => item.kind === 'tab')
      .map(item => item.value.tab)

  const first = await door('browser.open', {address: shop})
  h.browser.pages.at(-1).state.controls.add('One')
  const second = await door('browser.open', {address: 'https://news.example.com/today'})
  assert.deepEqual(list(), [first.tab, second.tab])
  // Another workspace sees nothing, and another machine is not here.
  assert.deepEqual(list({...owner, workspace: 'ws_other'}), [])
  assert.equal(
    kinds[1].read(null, {action: 'browser.list', input: {machine: 'machine_2'}, requester: owner}).code,
    'machine_offline'
  )

  // A task on the first tab, whose second control is not there, so that it waits.
  const requester = {
    kind: 'coordinator',
    id: 'surface_app',
    account: ACCOUNT,
    machine: OWN,
    grant: 'none',
    origin: 'none'
  }
  const done = h.link.send(OWN, {
    id: 'msg_1',
    op: 'do',
    body: {
      v: 1,
      operation: 'op_1',
      run: 'run_1',
      step: 0,
      action: 'browser.act',
      version: 2,
      target: {kind: 'tab', id: first.tab, revision: first.revision},
      digest: 'd1',
      input: {machine: OWN, tab: first.tab, address: shop, goal: 'Buy', steps: [click('One'), click('Two')]},
      requester,
      actor: {...requester, id: 'task_1'},
      workspace: WORKSPACE,
      base: null,
      policy: {},
      epoch: 1,
      deadline: START + 600_000,
      receiptId: 'rcpt_1',
      attempt: 1,
      needsApprover: false,
      approver: null
    }
  })
  await h.tick.advance(1000)
  const view = async () => (await door('browser.sessions', {})).sessions[0]
  const control = async op =>
    door('browser.control', {session: (await view()).id, revision: (await view()).revision, op})

  // The person takes the tab: it is in hand, and no turn is told of it.
  assert.equal((await control('take_over')).view.state, 'yours')
  assert.deepEqual(list(), [second.tab])
  assert.equal((await control('private')).view.private, true)
  assert.deepEqual(list(), [second.tab])

  // The task ends, the owner has the tab again, and it stays private.
  stopped = true
  await h.tick.advance(1000)
  const reply = await done
  assert.equal(reply.ok, true)
  assert.equal((await view()).state, 'ended')
  assert.deepEqual(list(), [second.tab])
})

// ---------------------------------------------------------------- the machine of a turn's device action

const timer = sender => ({
  sender,
  machine: OWN,
  action: 'devices.run.timer',
  input: {machine: OWN, seconds: 60},
  chosen: false,
  chat: 'chat_1',
  may: () => true
})
const app = {kind: 'coordinator', id: OWN}
const portal = {kind: 'web', id: 'device_portal'}

test("a saved destination of the portal's sender holds for the portal and not for the app, and an offer comes once", async t => {
  const hub = todayHub({
    data: {destinations: [{sender: portal.id, action: 'timer', target: lent.id}]},
    pool: {refresh: () => {}, recommend: () => lent}
  })
  const {ports} = await byHand(t, {hub})
  const saved = ports.catalogue.elsewhere(timer(portal))
  assert.equal(saved.code, 'ambiguous')
  assert.deepEqual(saved.machines, [{id: lent.id, name: lent.name}])
  assert.equal(ports.catalogue.elsewhere({...timer(portal), machine: lent.id}), null)

  // The app has no rule: it is offered the other machine, once, and never where the person chose one.
  assert.equal(ports.catalogue.elsewhere({...timer(app), chosen: true}), null)
  assert.equal(ports.catalogue.elsewhere({...timer(app), may: () => false}), null)
  const offer = ports.catalogue.elsewhere(timer(app))
  assert.deepEqual(
    offer.machines.map(one => one.name),
    [mac.name, lent.name]
  )
  assert.equal(ports.catalogue.elsewhere(timer(app)), null)
})

test('the gate refuses a step of a turn with the machines named, and leaves a workflow on its machine', () => {
  const elsewhere = () => ({code: 'ambiguous', say: 'whichMachine', machines: [{id: 'other', name: 'Other'}]})
  const {step} = createHarness({catalogue: {elsewhere}})
  const input = {machine: 'coordinator_1', action: 'timer', seconds: 60}
  const refused = step('devices.run.timer', input)
  assert.deepEqual([refused.ok, refused.code, refused.say], [false, 'ambiguous', 'whichMachine'])
  assert.deepEqual(refused.candidates[0].value, {machine: 'other', name: 'Other'})
  assert.equal(step('devices.run.timer', input, {fields: {kind: 'workflow'}}).ok, true)
})

// ---------------------------------------------------------------- a device action on another device

// Today's jobs, as far as act reads them. What the device does with a job is the test's to say.
function jobsHub() {
  const jobs = []
  const hub = todayHub({
    enqueue(_self, device, _message, proposal) {
      const job = {id: 'job_' + jobs.length, target: device.id, ...proposal, status: 'pending', result: ''}
      jobs.push(job)
      return {job}
    },
    async runAuthorized() {},
    async resolve(_self, id, {status}) {
      jobs.find(job => job.id === id).status = status
    }
  })
  return {jobs, hub}
}

// A timer for the phone, sent through the link to the executor of this machine.
const onPhoneTimer = link =>
  link.send(OWN, {
    id: 'msg_1',
    op: 'do',
    body: {
      v: 1,
      operation: 'op_1',
      run: 'run_1',
      step: 0,
      action: 'devices.run.timer',
      version: 1,
      target: {kind: 'machine', id: OWN, revision: null},
      digest: 'd1',
      input: {machine: phone.id, action: 'timer', seconds: 60},
      requester: owner,
      actor: owner,
      workspace: WORKSPACE,
      base: null,
      policy: {},
      epoch: 1,
      deadline: START + 600_000,
      receiptId: 'rcpt_1',
      attempt: 1,
      needsApprover: false,
      approver: null
    }
  })

test('another device: a receipt after three seconds gives done', async t => {
  const {jobs, hub} = jobsHub()
  const {tick, link} = await byHand(t, {hub})
  const sent = onPhoneTimer(link)
  await tick.advance(3000)
  Object.assign(jobs[0], {status: 'done', result: 'Timer started.'})
  await tick.advance(1000)
  assert.equal((await sent).receipt.outcome, 'done')
})

test('another device that never takes the job: refused, and no job stays pending', async t => {
  const {jobs, hub} = jobsHub()
  const {tick, link} = await byHand(t, {hub})
  const sent = onPhoneTimer(link)
  await tick.advance(60_000)
  const {receipt} = await sent
  assert.deepEqual([receipt.outcome, receipt.proof], ['failed', null])
  assert.deepEqual(
    jobs.map(job => job.status),
    ['cancelled']
  )
})

test('another device that took the job and never answers: unknown, and it is not sent again', async t => {
  const {jobs, hub} = jobsHub()
  const {tick, link} = await byHand(t, {hub})
  const sent = onPhoneTimer(link)
  await tick.advance(3000)
  jobs[0].status = 'running'
  await tick.advance(60_000)
  assert.equal((await sent).code, 'unknown_outcome')
  assert.deepEqual(
    jobs.map(job => job.status),
    ['running']
  )
})
