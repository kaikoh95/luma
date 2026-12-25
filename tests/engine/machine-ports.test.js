// Contract 5.19, PUT TOGETHER: what hub/machine-ports.js makes of today's hub for the engine, and the way live of
// Contract 5.1. Today's hub and the device actions are doubles in memory.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {test} from 'node:test'
import {openEngine} from '../../hub/cutover.js'
import {hostSecrets} from '../../hub/host-secrets.js'
import {machineDoors} from '../../hub/machine-doors.js'
import {machinePorts} from '../../hub/machine-ports.js'
import {desktop, mobile} from '../../hub/planner.js'
import {eligible, matchesIntent} from '../../hub/requests.js'
import {createSessions} from '../../hub/run-session.js'
import {clock, random} from '../support/clock.js'
import {createHarness} from '../support/gate.js'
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
  const ports = machinePorts({
    base: base(),
    dir,
    open: {clock: tick, resolve: async () => '93.184.216.34', ...open}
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
  return {dir, tick, ports, link}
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

// ---------------------------------------------------------------- the way live

test('browser.control through live writes nothing: the store has the bytes of before. An entry of another name with live is refused at the start', async t => {
  let ids = 0,
    taken = 0
  let sessions
  const h = await hosted(t, ({tick}) => {
    sessions = createSessions({clock: tick, newId: prefix => prefix + ++ids})
    return {engine: {doors: machineDoors({sessions})}}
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

// ---------------------------------------------------------------- the recordings of Beam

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
