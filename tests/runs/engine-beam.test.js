// Contract 3D: the shipped Beam task over a scripted Beams and the shipped surfaces. The tests with sessions
// run the shipped Beams and sessions, and only the far end of the extension is scripted.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {Beams} from '../../hub/beam.js'
import {createAppTask} from '../../hub/engine-app.js'
import {createBeamTask} from '../../hub/engine-beam.js'
import {createSessions} from '../../hub/run-session.js'
import {clock as scripted} from '../support/clock.js'
import {tempFolder} from '../support/temp.js'
import {createSurfaces} from '../../hub/engine-surfaces.js'

const portal = 'https://luma.example.com'
const shop = 'https://shop.example.com/cart'
const surfaces = createSurfaces({portal})
const buy = {role: 'button', label: 'Buy', op: 'click', ref: 'ref_buy'}
const name = {role: 'textbox', label: 'Name', op: 'fill', ref: 'ref_name'}
const steps = [
  {op: 'fill', role: 'textbox', name: 'Name', text: 'Sam'},
  {op: 'click', role: 'button', name: 'Buy'}
]

// Beams in memory. view is what a look answers. queued runs while an input waits, before its check.
// sent holds each input that left, lost makes the answer of an input fail after it left.
function world({opened = {}, queued, afterSend, lost = false} = {}) {
  const calls = [],
    sent = []
  const view = {url: shop, private: false, revision: 7, controls: [name, buy]}
  const tab = {chat: 'chat_1', private: false, controller: 'agent', ...opened}
  const beams = {
    async open(request) {
      calls.push('open')
      beams.request = request
      return tab
    },
    async action(of, chat, {op, ref, revision, value, before}) {
      assert.equal(of, tab)
      assert.equal(chat, 'chat_1')
      calls.push(op === 'inspect' ? 'inspect' : 'act')
      if (op !== 'inspect') {
        queued?.()
        before()
        sent.push({op, ref, revision, value})
        if (lost) throw new Error('the answer is lost')
        afterSend?.(view, sent.length)
      }
      return structuredClone(view)
    }
  }
  const task = createBeamTask({beams, surfaces, newChat: () => 'chat_1'})
  const said = {no: false}
  const may = () => (said.no ? {ok: false, code: 'stopped'} : {ok: true})
  const command = ({action = 'beam.act', id = 'new', address = shop, list = steps} = {}) => ({
    action,
    run: 'run_1',
    target: {kind: 'tab', id, revision: null},
    input: {machine: 'machine_1', tab: id, address, goal: 'Buy it', steps: list}
  })
  const run = () => task.perform(command(), {may})
  return {task, beams, calls, sent, view, said, may, command, run}
}

test('A Beam task on a surface of Luma is refused and opens no tab', async () => {
  const w = world()
  const command = w.command({address: portal + '/'})
  assert.equal(w.task.ready(command), 'unsupported')
  assert.equal((await w.task.perform(command, {may: w.may})).outcome, 'failed')
  assert.deepEqual(w.calls, [])
})

test('A Beam task of another kind is refused with unsupported', () => {
  const w = world()
  assert.equal(w.task.ready(w.command({action: 'beam.replay'})), 'unsupported')
  assert.equal(w.task.ready(w.command()), null)
})

test('A Beam task on a tab that is already open is refused with unsupported', async () => {
  const w = world()
  const command = w.command({id: 'tab_9'})
  assert.equal(w.task.ready(command), 'unsupported')
  await w.task.perform(command, {may: w.may})
  assert.deepEqual(w.calls, [])
})

test('A Beam task opens a tab, looks, acts and looks again before each later step', async () => {
  const w = world()
  const answer = await w.run()
  assert.equal(answer.outcome, 'done')
  assert.equal(answer.proof, 'dispatched')
  // Beam looks again by itself after each act, so no inspect follows the last one.
  assert.deepEqual(w.calls, ['open', 'inspect', 'act', 'inspect', 'act'])
  assert.deepEqual(w.beams.request, {chat: 'chat_1', url: shop, agent: 'Luma', run: 'run_1', controller: 'agent'})
  assert.deepEqual(w.sent, [
    {op: 'fill', ref: 'ref_name', revision: 7, value: 'Sam'},
    {op: 'click', ref: 'ref_buy', revision: 7, value: undefined}
  ])
})

test('A Beam task whose control is missing or there twice sends no input', async () => {
  for (const controls of [[buy], [name, name, buy]]) {
    const w = world()
    w.view.controls = controls
    assert.equal((await w.run()).outcome, 'failed')
    assert.deepEqual(w.sent, [])
  }
})

test("A Beam tab that is private or in the person's hands ends the task as stopped", async () => {
  for (const opened of [{private: true}, {controller: 'person'}]) {
    const w = world({opened})
    assert.equal((await w.run()).outcome, 'stopped')
    assert.deepEqual(w.calls, ['open'])
  }
  const later = world()
  later.view.private = true
  assert.equal((await later.run()).outcome, 'stopped')
  assert.deepEqual(later.sent, [])
})

test('A Beam tab that shows a refused address or none gets no input', async () => {
  for (const url of [portal + '/', undefined]) {
    const w = world()
    w.view.url = url
    assert.equal((await w.run()).outcome, 'failed')
    assert.deepEqual(w.sent, [])
  }
})

test('A Beam tab that shows a refused address after the last input ends the task as failed', async () => {
  const w = world({afterSend: (view, count) => count === 2 && (view.url = portal + '/')})
  const answer = await w.run()
  assert.equal(answer.outcome, 'failed')
  assert.equal(answer.proof, 'dispatched')
  assert.equal(w.sent.length, 2)
})

test('A no that comes while a Beam input waits in its queue keeps that input back', async () => {
  const w = world({queued: () => (w.said.no = true)})
  const answer = await w.run()
  assert.equal(answer.outcome, 'stopped')
  assert.equal(answer.proof, null)
  assert.deepEqual(w.calls, ['open', 'inspect', 'act'])
  assert.deepEqual(w.sent, [])
})

test('A Beam input whose answer is lost is unknown and not sent again', async () => {
  const w = world({lost: true})
  // perform throws, which the executor answers as unknown_outcome.
  await assert.rejects(w.run(), /the answer is lost/)
  assert.equal(w.sent.length, 1)
  assert.deepEqual(w.calls, ['open', 'inspect', 'act'])
})

const profile = '22222222-2222-4222-8222-222222222222'
const uuid = n => '44444444-4444-4444-8444-' + String(n).padStart(12, '0')
const by = {account: 'account_1', viewer: 'app'}
const click = label => ({op: 'click', role: 'button', label})
const flowId = uuid(900)

// The shipped Beams with a scripted extension at the far end of send, and the shipped sessions.
function live(t, {flow = [click('First')], connected = true} = {}) {
  const dir = tempFolder(t)
  mkdirSync(join(dir, 'Applications', 'Google Chrome.app'), {recursive: true})
  const time = scripted({at: 1_000_000})
  const saved = {id: flowId, name: 'Orders', url: shop, steps: flow, revision: 3}
  const hub = {
    data: {beams: connected ? {[profile]: {browser: 'chrome', name: 'Work'}} : {}},
    save() {},
    beamFlows: {list: () => [saved], get: id => (id === saved.id ? saved : undefined)}
  }
  const beams = new Beams(hub, dir, {platform: 'darwin', home: dir, location: join(dir, 'Applications'), now: time.now})
  if (connected) beams.links.set(profile, {})
  const page = {
    url: shop,
    private: false,
    lose: false,
    headings: ['Results'],
    controls: ['First', 'Third', 'Fourth'].map((label, ref) => ({ref, role: 'button', label, op: 'click'})),
    packets: [],
    clicks: [],
    tabs: 0,
    revisions: 0
  }
  page.controls.push({ref: 9, role: 'textbox', label: 'Name', op: 'fill', value: 'field content'})
  beams.send = async (beam, op, input = {}) => {
    page.packets.push(op)
    if (op === 'open') return {id: ++page.tabs, window: 1}
    if (op === 'act') {
      page.clicks.push(page.controls.find(one => one.ref === input.ref).label)
      if (page.lose) throw new Error('no answer')
    }
    if (op !== 'inspect') return true
    if (page.private) return {private: true}
    const {url, headings, controls} = page
    return {revision: uuid(++page.revisions), url, title: 'Shop', headings, controls, pageText: ['Two orders']}
  }
  let ids = 0
  const sessions = createSessions({clock: time, newId: prefix => prefix + ++ids})
  const holds = []
  const watched = {
    ...sessions,
    begin(what) {
      const session = sessions.begin(what)
      return {
        ...session,
        hold(reason) {
          holds.push(reason)
          session.hold(reason)
        }
      }
    }
  }
  const task = createBeamTask({beams, surfaces, newChat: () => uuid(++ids), sessions: watched, clock: time})
  const said = {no: null}
  const may = () => (said.no ? {ok: false, code: said.no} : {ok: true})
  const command = (action, input, id = input.tab ?? 'new') => ({
    action,
    operation: 'op_1',
    run: 'run_1',
    step: 0,
    workspace: 'workspace_1',
    requester: {account: 'account_1'},
    target: {kind: action === 'beam.manage' ? 'machine' : 'tab', id, revision: null},
    deadline: time.now() + 600_000,
    input: {machine: 'machine_1', ...input}
  })
  const replay = () => command('beam.replay', {tab: 'new', workflow: flowId, revision: 3, address: shop, key: 'key_1'})
  const act = (steps, tab = 'new', address = shop) => command('beam.act', {tab, address, goal: 'Buy it', steps})
  const view = () => sessions.list(by)[0]
  const run = what => task.perform(what, {may})
  // Lets the task run to its next wait and gives the session that it then shows.
  async function until(state) {
    for (let i = 0; i < 50 && view()?.state !== state; i++) await time.advance(0)
    assert.equal(view()?.state, state)
    return view()
  }
  const control = op => sessions.control(view().id, {revision: view().revision, op}, by)
  async function attach() {
    const tab = await beams.open({chat: uuid(800), url: shop, agent: 'Luma', controller: 'agent'})
    await beams.action(tab, tab.chat, {op: 'inspect'})
    page.packets.length = 0
    return tab
  }
  return {time, beams, page, sessions, holds, task, said, may, command, replay, act, view, run, until, control, attach}
}

test('a replay of four steps: the third control has another name, the session says control_changed, the page gets its old name, Continue, done. The counter of the model port stands at 0 and each click is there once', async t => {
  const w = live(t, {flow: [click('First'), {op: 'check', label: 'Results'}, click('Third'), click('Fourth')]})
  w.page.controls[1].label = 'Renamed'
  const answer = w.run(w.replay())
  const held = await w.until('held')
  assert.equal(held.reason, 'control_changed')
  assert.equal(held.at.index, 2)
  w.page.controls[1].label = 'Third'
  assert.equal((await w.control('continue')).ok, true)
  const done = await answer
  assert.equal(done.outcome, 'done')
  assert.equal(done.proof, 'dispatched')
  assert.deepEqual(w.page.clicks, ['First', 'Third', 'Fourth'])
  const flow = JSON.stringify({id: flowId, name: 'Orders', revision: 3, steps: [], url: shop})
  assert.equal(done.evidence.ref, flowId + '#4')
  assert.match(done.evidence.sha, /^sha256:[0-9a-f]{64}$/)
  assert.notEqual(done.evidence.sha, 'sha256:' + createHash('sha256').update(flow).digest('hex'))
})

test('a manual step and a private one wait for the person and are taken as made after Continue. A wrong page and a failed check have their own reason', async t => {
  const manual = live(t, {flow: [{op: 'manual', label: 'Sign in'}, click('First')]})
  const first = manual.run(manual.replay())
  assert.equal((await manual.until('held')).reason, 'person_step')
  await manual.control('continue')
  assert.equal((await first).outcome, 'done')
  assert.deepEqual(manual.page.clicks, ['First'])

  const hidden = live(t)
  hidden.page.private = true
  const second = hidden.run(hidden.replay())
  assert.equal((await hidden.until('held')).reason, 'private_step')
  hidden.page.private = false
  await hidden.control('continue')
  assert.equal((await second).outcome, 'done')
  assert.deepEqual(hidden.page.clicks, [])

  for (const [step, reason, mend] of [
    [{op: 'visit', url: shop + '/paid'}, 'page_changed', page => (page.url = shop + '/paid')],
    [{op: 'check', label: 'Paid'}, 'check_failed', page => (page.headings = ['Paid'])]
  ]) {
    const w = live(t, {flow: [step]})
    const answer = w.run(w.replay())
    assert.equal((await w.until('held')).reason, reason)
    mend(w.page)
    await w.control('continue')
    assert.equal((await answer).outcome, 'done')
  }
})

test("a fill that Beams refuses is failed with proof null and not unknown (gate list line 88, the engine's half)", async t => {
  const w = live(t)
  const answer = await w.run(w.act([{op: 'fill', role: 'textbox', name: 'Name', text: 'x'.repeat(200)}]))
  assert.equal(answer.outcome, 'failed')
  assert.equal(answer.proof, null)
  assert.equal(w.page.packets.includes('act'), false)
})

test('an attached tab: used and left open. Another origin than on the card: stale_revision before anything was sent', async t => {
  const w = live(t)
  const tab = await w.attach()
  const steps = [{op: 'click', role: 'button', name: 'First'}]
  const other = w.act(steps, tab.key, 'https://other.example.com/')
  assert.equal(w.task.ready(other), 'stale_revision')
  assert.equal((await w.run(other)).outcome, 'failed')
  assert.deepEqual(w.page.packets, [])
  assert.equal((await w.run(w.act(steps, tab.key))).outcome, 'done')
  assert.deepEqual(w.page.clicks, ['First'])
  assert.equal(w.beams.tabs.get(tab.key), tab)
  assert.equal(w.page.packets.includes('open'), false)
  assert.equal(w.page.packets.includes('release'), false)
})

test('a revocation, a new epoch and a stop during a hold each end it within a second with no further packet, and told through before they end it too and make no hold', async t => {
  const missing = [{op: 'click', role: 'button', name: 'Gone'}]
  for (const code of ['not_connected', 'stale_epoch', 'stopped']) {
    for (const start of [w => w.act(missing), w => w.replay()]) {
      const w = live(t, {flow: [click('Gone')]})
      const answer = w.run(start(w))
      await w.until('held')
      const packets = w.page.packets.length
      w.said.no = code
      await w.time.advance(1000)
      assert.equal((await answer).outcome, 'stopped')
      assert.equal(w.page.packets.length, packets)
      assert.equal(w.view().state, 'ended')
    }
  }
  for (const start of [w => w.act([{op: 'click', role: 'button', name: 'First'}]), w => w.replay()]) {
    const w = live(t)
    const action = w.beams.action.bind(w.beams)
    // The no comes while the input waits in the queue of Beams, so before is what says it.
    w.beams.action = (tab, owner, data) => {
      if (data.op !== 'inspect') w.said.no = 'stopped'
      return action(tab, owner, data)
    }
    const answer = await w.run(start(w))
    assert.equal(answer.outcome, 'stopped')
    assert.equal(answer.proof, null)
    assert.deepEqual(w.page.clicks, [])
    assert.deepEqual(w.holds, [])
  }
})

test('a Beam task that is taken over waits, and after the hand back makes the step once', async t => {
  for (const start of [w => w.act([{op: 'click', role: 'button', name: 'First'}]), w => w.replay()]) {
    const w = live(t)
    const action = w.beams.action.bind(w.beams)
    let taking = null
    w.beams.action = async (tab, owner, data) => {
      const seen = await action(tab, owner, data)
      taking ??= w.control('take_over')
      await taking
      return seen
    }
    const answer = w.run(start(w))
    await w.until('yours')
    assert.deepEqual(w.page.clicks, [])
    assert.equal((await w.control('hand_back')).ok, true)
    assert.equal((await answer).outcome, 'done')
    assert.deepEqual(w.page.clicks, ['First'])
  }
})

test('a hand back of a Beam tab that stands on another origin is refused and it stays with the person', async t => {
  const w = live(t)
  const answer = w.run(w.act([{op: 'click', role: 'button', name: 'Gone'}]))
  await w.until('held')
  await w.control('take_over')
  w.page.url = 'https://other.example.com/'
  assert.deepEqual(await w.control('hand_back'), {ok: false, code: 'unsupported'})
  assert.equal(w.view().state, 'yours')
  w.said.no = 'stopped'
  await w.time.advance(1000)
  assert.equal((await answer).outcome, 'stopped')
})

test('a replay whose click got no answer: unknown_outcome, one click by the count of the page, and no Continue', async t => {
  const w = live(t)
  w.page.lose = true
  // perform throws, which the executor answers as unknown_outcome.
  await assert.rejects(w.run(w.replay()))
  assert.deepEqual(w.page.clicks, ['First'])
  assert.equal(w.view().state, 'ended')
  assert.deepEqual(w.view().controls, [])
})

test("beam.read and desktop.inspect send one inspect and no input. No field's content and no label that permittedLabel refuses stands in what they give", async t => {
  const w = live(t)
  const tab = await w.attach()
  const read = await w.run(w.command('beam.read', {tab: tab.key, address: shop}))
  assert.equal(read.outcome, 'done')
  assert.deepEqual(w.page.packets, ['inspect'])
  assert.equal(read.data[0].kind, 'page')
  assert.equal(read.data[0].value.title, 'Shop')
  assert.equal(read.data[0].value.text, 'Two orders')
  assert.deepEqual(read.data[0].value.controls[0], {role: 'button', label: 'First'})
  assert.equal(JSON.stringify(read).includes('field content'), false)

  const calls = []
  const app = createAppTask({
    adapter: async command => {
      calls.push(command.op)
      const controls = [
        {role: 'button', label: 'Save', signature: 'sig_save', value: 'field content'},
        {role: 'button', label: 'Refused', signature: 'sig_refused'}
      ]
      return {ok: true, application: 'Notepad', bundle: null, scope: 'window_1', controls}
    },
    surfaces,
    sessions: w.sessions,
    allowed: label => label !== 'Refused',
    clock: w.time
  })
  const command = w.command('desktop.inspect', {application: 'Notepad'})
  assert.equal(app.ready(command), null)
  const seen = await app.perform(command, {may: w.may})
  assert.equal(seen.outcome, 'done')
  assert.deepEqual(calls, ['inspect'])
  assert.equal(seen.data[0].kind, 'window')
  assert.deepEqual(seen.data[0].value, {application: 'Notepad', controls: [{role: 'button', label: 'Save'}]})
  assert.equal(seen.data[0].omitted, 1)
})

test('without sessions every test of step 3 passes unchanged', () => {
  const w = world()
  for (const action of ['beam.read', 'beam.replay', 'beam.manage'])
    assert.equal(w.task.ready(w.command({action})), 'unsupported')
})

test('beam.manage: an unsupported browser is refused with nothing prepared. A supported one waits and is done only when the profile is connected. A Continue before that leaves it waiting, and no code stands in anything it gives', async t => {
  const w = live(t, {connected: false})
  w.beams.enrollment = {browser: 'chrome', code: '13572468', expires: w.time.now() + 300_000, attempts: 0}
  const offer = {...w.beams.enrollment}
  const manage = browser => w.command('beam.manage', {browser, key: 'key_1'}, 'machine_1')
  assert.equal(w.task.ready(manage('Comet')), 'unsupported')
  assert.equal((await w.run(manage('Comet'))).outcome, 'failed')
  assert.equal(w.view(), undefined)

  let settled = false
  const answer = w.run(manage('Google Chrome')).finally(() => (settled = true))
  const held = await w.until('held')
  assert.equal(held.reason, 'person_step')
  assert.equal((await w.control('continue')).ok, true)
  await w.until('held')
  assert.equal(settled, false)
  const shown = [w.view()]
  w.beams.profiles[profile] = {browser: 'chrome', name: 'Work'}
  await w.time.advance(1000)
  assert.equal(settled, false)
  w.beams.links.set(profile, {})
  await w.time.advance(1000)
  const done = await answer
  assert.equal(done.outcome, 'done')
  assert.equal(done.proof, 'read_back')
  assert.deepEqual(done.evidence, {kind: 'observation', ref: profile, sha: null})
  assert.equal(JSON.stringify([done, shown, w.view()]).includes(offer.code), false)
  assert.deepEqual(w.beams.enrollment, offer)
  assert.deepEqual(w.page.packets, [])

  assert.equal((await w.run(manage('chrome'))).outcome, 'done')
})
