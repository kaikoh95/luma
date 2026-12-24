import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createInput} from '../../hub/engine-input.js'
import {createSurfaces} from '../../hub/engine-surfaces.js'
import {createTab} from '../../hub/engine-tab.js'
import {createSessions} from '../../hub/run-session.js'
import {clock as scripted} from '../support/clock.js'

const by = {account: 'account_1', viewer: 'app'}
const names = ['One', 'Two', 'Three', 'Four']
const click = name => ({op: 'click', role: 'button', name})
const workspace = 'ws_1'
const shop = 'https://shop.example.com/cart'
const portal = 'https://luma.example.com'
const owner = {
  kind: 'coordinator',
  id: 'surface_app',
  account: 'account_1',
  machine: 'machine_1',
  grant: 'none',
  origin: 'none'
}

// A page in memory: its controls by name, and what arrived at it, in order.
function fakePage() {
  const state = {url: shop, title: 'Cart', text: 'Your cart', controls: new Set(names), log: [], frames: []}
  const places = []
  const point = name => {
    if (!places.includes(name)) places.push(name)
    return {x: places.indexOf(name) * 20 + 10, y: 10}
  }
  const arrived = entry => {
    state.log.push(entry)
    state.onInput?.(entry)
  }
  const main = {
    url: () => state.url,
    parentFrame: () => null,
    evaluate: async (_, most) => ({text: state.text.slice(0, most), length: state.text.length})
  }
  return {
    state,
    point,
    arrived,
    title: async () => state.title,
    mainFrame: () => main,
    frames: () => [main, ...state.frames],
    getByRole: (_, {name}) => ({
      count: async () => (state.controls.has(name) ? 1 : 0),
      isVisible: async () => true,
      isEnabled: async () => true,
      evaluate: async () => point(name)
    }),
    cdp: {
      async send(method, args) {
        if (method === 'Input.insertText') arrived(`type ${args.text}`)
        if (args.type === 'mouseReleased') arrived(`click ${places[(args.x - 10) / 20]}`)
        return {}
      }
    }
  }
}

// HELD as Contract 3C lets a test make it: a page in memory and a real lease.
function fakeTabs() {
  const page = fakePage()
  const lease = createTab({workspace, actor: owner, device: 'machine_1', profile: 'profile_1', handle: 'tab_1'})
  let live = true
  const held = {
    handle: 'tab_1',
    page,
    cdp: page.cdp,
    lease,
    workspace,
    actor: owner,
    address: () => page.state.url,
    live: () => live
  }
  return {
    page,
    held: handle => (live && handle === 'tab_1' ? held : null),
    frame: async () => null,
    async touch(_, {target, seq, input}) {
      const taken = lease.input({target, seq, value: input.op})
      if (!taken.ok) return taken
      page.arrived(input.op === 'type' ? `type ${input.text}` : 'click Other')
      return {ok: true, applied: taken.applied}
    },
    navigate(address) {
      page.state.url = address
      lease.navigate()
    },
    close() {
      live = false
      lease.close()
    }
  }
}

// One tab with four buttons, the input of a task over it and the sessions of this machine.
function world({withSessions = true} = {}) {
  const clock = scripted({at: 1000})
  const tabs = fakeTabs()
  let ids = 0
  const sessions = createSessions({clock, newId: prefix => prefix + ++ids})
  const input = createInput({
    tabs,
    surfaces: createSurfaces({portal}),
    clock,
    sessions: withSessions ? sessions : null
  })
  const said = {no: null}
  const command = (steps = names.map(click)) => ({
    action: 'browser.act',
    version: 2,
    operation: 'op_1',
    run: 'run_1',
    step: 0,
    workspace,
    requester: {...owner},
    actor: {...owner, id: 'task_1'},
    target: {kind: 'tab', id: 'tab_1', revision: 1},
    input: {machine: 'machine_1', tab: 'tab_1', address: shop, goal: 'Buy', steps},
    deadline: 600_000
  })
  const may = () => {
    if (said.no) return {ok: false, state: 'stopped', code: said.no}
    return clock.now() > 600_000 ? {ok: false, state: 'blocked', code: 'expired'} : {ok: true}
  }
  const view = () => sessions.list(by)[0]
  const control = op => sessions.control(view().id, {revision: view().revision, op}, by)
  const run = () => input.perform(command(), {may})
  const {page} = tabs
  return {clock, tabs, page, log: page.state.log, sessions, input, said, command, may, view, control, run}
}

// Does something once, when the named input arrives at the page.
function when(w, entry, act) {
  w.page.state.onInput = arrived => {
    if (arrived !== entry) return
    w.page.state.onInput = null
    act()
  }
}

const settle = w => w.clock.advance(1000)

test('two of four steps, take over, the person clicks and types through touch, hand back, and each input arrives once and in order', async () => {
  const w = world()
  let taken
  when(w, 'click Two', () => (taken = w.control('take_over')))
  const done = w.run()
  await settle(w)
  assert.equal((await taken).ok, true)
  assert.equal(w.view().state, 'yours')
  const {id, revision} = w.view()
  const at = w.page.point('Other')
  await w.sessions.input(id, {revision, seq: 0, input: {op: 'click', x: at.x / 1280, y: at.y / 800}}, by)
  await w.sessions.input(id, {revision, seq: 1, input: {op: 'type', text: 'me'}}, by)
  assert.equal((await w.control('hand_back')).ok, true)
  await settle(w)
  const answer = await done
  assert.equal(answer.outcome, 'done')
  assert.equal(answer.evidence.ref, 'tab_1#4')
  assert.deepEqual(w.log, ['click One', 'click Two', 'click Other', 'type me', 'click Three', 'click Four'])
  assert.equal(w.sessions.list(by).length, 1)
})

test('a takeover between the yes and the send lets at most that one input arrive', async () => {
  const w = world()
  when(w, 'click One', () => w.control('take_over'))
  const done = w.run()
  await settle(w)
  await settle(w)
  assert.deepEqual(w.log, ['click One'])
  w.said.no = 'stopped'
  await settle(w)
  assert.equal((await done).outcome, 'stopped')
})

test('a takeover in the middle of a look sends nothing', async () => {
  const w = world()
  w.page.state.controls.delete('One')
  const done = w.run()
  await settle(w)
  await w.control('take_over')
  w.page.state.controls.add('One')
  await settle(w)
  assert.deepEqual(w.log, [])
  w.said.no = 'stopped'
  await settle(w)
  assert.equal((await done).outcome, 'stopped')
})

test('a control that is gone holds, and after it came back a Continue finishes the task', async () => {
  const w = world()
  w.page.state.controls.delete('Three')
  const done = w.run()
  await w.clock.advance(6000)
  assert.equal(w.view().state, 'held')
  assert.equal(w.view().reason, 'control_changed')
  w.page.state.controls.add('Three')
  assert.equal((await w.control('continue')).ok, true)
  await settle(w)
  assert.equal((await done).outcome, 'done')
  assert.deepEqual(w.log, ['click One', 'click Two', 'click Three', 'click Four'])
})

test('without a Continue the deadline ends a hold as stopped with what was done', async () => {
  const w = world()
  w.page.state.controls.delete('Three')
  const done = w.run()
  await w.clock.advance(601_000)
  const answer = await done
  assert.equal(answer.outcome, 'stopped')
  assert.equal(answer.proof, 'dispatched')
  assert.equal(answer.evidence.ref, 'tab_1#2')
  assert.equal(w.view().state, 'ended')
  assert.equal(w.view().reason, 'expired')
})

test('a takeover without a session ends the task, also during a look that ran out of its time', async () => {
  for (const wait of [1000, 4999]) {
    const w = world({withSessions: false})
    w.page.state.controls.delete('One')
    const done = w.run()
    await w.clock.advance(wait)
    w.tabs.held('tab_1').lease.takeover({account: 'account_1'})
    await w.clock.advance(6000)
    assert.equal((await done).outcome, 'stopped')
    assert.deepEqual(w.log, [])
  }
})

test('hand back on a surface of Luma answers no with the code, and the tab stays with the person', async () => {
  const w = world()
  when(w, 'click One', () => w.control('take_over'))
  const done = w.run()
  await settle(w)
  w.tabs.navigate(portal + '/')
  assert.deepEqual(await w.control('hand_back'), {ok: false, code: 'unsupported'})
  assert.equal(w.view().state, 'yours')
  w.said.no = 'stopped'
  await settle(w)
  await done
})

test('hand back on a closed tab answers no', async () => {
  const w = world()
  when(w, 'click One', () => w.control('take_over'))
  const done = w.run()
  await settle(w)
  const {id, revision} = w.view()
  w.tabs.close()
  const answer = await w.sessions.control(id, {revision, op: 'hand_back'}, by)
  assert.equal(answer.ok, false)
  await settle(w)
  assert.equal((await done).outcome, 'stopped')
})

for (const state of ['hold', 'takeover'])
  test(`during a ${state} a stop, a revocation and a new epoch each end the task within a second`, async () => {
    for (const code of ['stopped', 'not_found', 'coordinator_offline']) {
      const w = world()
      if (state === 'hold') w.page.state.controls.delete('Two')
      else when(w, 'click One', () => w.control('take_over'))
      const done = w.run()
      await w.clock.advance(6000)
      assert.equal(w.view().state, state === 'hold' ? 'held' : 'yours')
      let answer
      done.then(got => (answer = got))
      w.said.no = code
      await w.clock.advance(999)
      assert.equal(answer?.outcome, 'stopped')
      assert.equal(
        (await w.sessions.control(w.view().id, {revision: w.view().revision, op: 'hand_back'}, by)).ok,
        false
      )
      await settle(w)
      assert.deepEqual(w.log, ['click One'])
    }
  })

test('after the end of a task the tab is the owner’s again, also where the person had it', async () => {
  const w = world()
  when(w, 'click One', () => w.control('take_over'))
  const done = w.run()
  await settle(w)
  w.said.no = 'stopped'
  await settle(w)
  await done
  assert.deepEqual(w.tabs.held('tab_1').lease.target().control, owner)
})

test('a sign-in that moved to another address of the same origin: hand back goes on there, once', async () => {
  const w = world()
  when(w, 'click One', () => w.control('take_over'))
  const done = w.run()
  await settle(w)
  w.tabs.navigate('https://shop.example.com/signed-in')
  assert.equal((await w.control('hand_back')).ok, true)
  await settle(w)
  assert.equal((await done).outcome, 'done')
  assert.deepEqual(w.log, ['click One', 'click Two', 'click Three', 'click Four'])
})

test('on another origin hand back says unsupported and the tab stays with the person', async () => {
  const w = world()
  when(w, 'click One', () => w.control('take_over'))
  const done = w.run()
  await settle(w)
  w.tabs.navigate('https://elsewhere.example.org/')
  assert.deepEqual(await w.control('hand_back'), {ok: false, code: 'unsupported'})
  assert.equal(w.view().state, 'yours')
  w.said.no = 'stopped'
  await settle(w)
  await done
})

test('a click of the task that navigates holds with page_changed, and one Continue is enough', async () => {
  const w = world()
  when(w, 'click One', () => w.tabs.navigate('https://shop.example.com/step-2'))
  const done = w.run()
  await settle(w)
  assert.equal(w.view().reason, 'page_changed')
  assert.equal((await w.control('continue')).ok, true)
  await settle(w)
  assert.equal((await done).outcome, 'done')
  assert.deepEqual(w.log, ['click One', 'click Two', 'click Three', 'click Four'])
})

const reading = (w, revision) => ({
  action: 'browser.read',
  version: 1,
  workspace,
  requester: {...owner},
  target: {kind: 'tab', id: 'tab_1', revision},
  input: {machine: 'machine_1', tab: 'tab_1', address: shop}
})

for (const revision of [1, undefined])
  test(`browser.read gives title, text and address of the tab with its sha, ${revision ? 'with' : 'without'} a revision, and sends no input`, async () => {
    const w = world()
    const before = w.tabs.held('tab_1').lease.target()
    const answer = await w.input.perform(reading(w, revision), {may: w.may})
    const [item] = answer.data
    assert.equal(answer.outcome, 'done')
    assert.equal(answer.proof, 'read_back')
    assert.deepEqual(item.value, {title: 'Cart', address: shop, text: 'Cart\nYour cart'})
    assert.equal(item.author.kind, 'external')
    assert.deepEqual(item.source, {kind: 'tab', id: 'tab_1', revision: 1, sha: answer.evidence.sha})
    assert.match(item.source.sha, /^sha256:[0-9a-f]{64}$/)
    assert.deepEqual(w.log, [])
    assert.deepEqual(w.tabs.held('tab_1').lease.target(), before)
  })

test('browser.read is cut at its limit', async () => {
  const w = world()
  w.page.state.text = 'a'.repeat(30_000)
  const [item] = (await w.input.perform(reading(w, 1), {may: w.may})).data
  assert.equal(item.value.text.length, 20_000)
  assert.equal(item.partial, true)
  assert.equal(item.omitted, 30_000 + 'Cart\n'.length - 20_000)
})

test('browser.read takes the text of frames from the same origin alone', async () => {
  const w = world()
  const main = w.page.mainFrame()
  const frame = (url, text) => ({
    url: () => url,
    parentFrame: () => main,
    evaluate: async () => ({text, length: text.length})
  })
  w.page.state.frames = [
    frame('https://shop.example.com/inner', 'inner'),
    frame('https://ads.example.org/', 'ad'),
    frame('about:srcdoc', 'written')
  ]
  const [item] = (await w.input.perform(reading(w, 1), {may: w.may})).data
  assert.equal(item.value.text, 'Cart\nYour cart\ninner\nwritten')
})

test('browser.read of a tab that somebody has taken answers needs_person', async () => {
  const w = world()
  w.tabs.held('tab_1').lease.takeover({account: 'account_1'})
  const answer = await w.input.perform(reading(w), {may: w.may})
  assert.deepEqual([answer.outcome, answer.code, answer.data], ['failed', 'needs_person', []])
})

test('browser.read of a tab that the person hid answers needs_person, also after the task has ended', async () => {
  const w = world()
  when(w, 'click One', () => w.control('take_over'))
  const done = w.run()
  await settle(w)
  assert.equal((await w.control('private')).ok, true)
  w.said.no = 'stopped'
  await settle(w)
  await done
  const answer = await w.input.perform(reading(w), {may: w.may})
  assert.deepEqual([answer.code, answer.data], ['needs_person', []])
})

test('a tab that the person hid is read again after the next browser.act on it has begun, and not before', async () => {
  const w = world()
  when(w, 'click One', () => w.control('take_over'))
  const done = w.run()
  await settle(w)
  assert.equal((await w.control('private')).ok, true)
  w.said.no = 'stopped'
  await settle(w)
  await done
  assert.equal((await w.input.perform(reading(w), {may: w.may})).code, 'needs_person')
  w.said.no = null
  const {generation} = w.tabs.held('tab_1').lease.target()
  const next = w.command()
  next.operation = 'op_2'
  next.target.revision = generation
  const second = w.input.perform(next, {may: w.may})
  await settle(w)
  assert.equal((await second).outcome, 'done')
  assert.equal((await w.input.perform(reading(w), {may: w.may})).outcome, 'done')
})

test('without sessions browser.read is unsupported', async () => {
  const w = world({withSessions: false})
  assert.equal(w.input.ready(reading(w, 1)), 'unsupported')
})
