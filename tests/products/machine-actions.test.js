import {describe, test} from 'node:test'
import assert from 'node:assert/strict'
import {createActions, machineKind} from '../../hub/machine-actions.js'
import {result} from '../../hub/engine-contract.js'
import {clock} from '../support/clock.js'
import {registry} from '../support/gate.js'

const machine = 'machine_1'
const address = 'https://example.com/page'
const command = (type, fields, deadline = null) => ({
  operation: 'op_1',
  action: 'devices.run.' + type,
  input: {machine, action: type, ...fields},
  deadline
})
const yes = () => ({ok: true})

// An act that counts what reached it, and answers what the test says.
function counting(answer = {state: 'done', say: 'Done.'}) {
  const seen = []
  const time = clock({at: 1000})
  const actions = createActions({
    clock: time,
    act: async request => {
      seen.push(request)
      return typeof answer === 'function' ? answer(request) : answer
    }
  })
  return {seen, time, actions}
}

describe('device actions over a counting act: one call, a no of may gives none, a lost answer is unknown and is not sent again', () => {
  test('device actions over a counting act: one call, and proof dispatched', async () => {
    const {seen, actions} = counting()
    const done = await actions.perform(command('launch', {app: 'Numbers'}), {may: yes})
    assert.deepEqual(done, {outcome: 'done', proof: 'dispatched', revision: null, evidence: null, data: []})
    assert.deepEqual(seen, [{machine, action: 'launch', app: 'Numbers', operation: 'op_1'}])
  })

  test('a no of may gives no call', async () => {
    const {seen, actions} = counting()
    const answer = await actions.perform(command('launch', {app: 'Numbers'}), {
      may: () => ({ok: false, state: 'blocked', code: 'expired'})
    })
    assert.deepEqual([answer.outcome, answer.proof, seen.length], ['stopped', null, 0])
  })

  test('a lost answer is unknown and is not sent again', async () => {
    const {seen, time, actions} = counting(() => new Promise(() => {}))
    const lost = assert.rejects(actions.perform(command('timer', {seconds: 60}), {may: yes}))
    await time.advance(registry.action('devices.run.timer').timeoutMs)
    await lost
    assert.equal(seen.length, 1)
  })
})

test('a failure that was dispatched and a refusal that began nothing differ in their proof', async () => {
  for (const [state, proof] of [
    ['failed', 'dispatched'],
    ['refused', null]
  ]) {
    const {actions} = counting({state, say: 'No.'})
    const answer = await actions.perform(command('volume', {level: 30}), {may: yes})
    assert.deepEqual([answer.outcome, answer.proof], ['failed', proof], state)
  }
})

test('the deadline of the command ends the wait before the time of the row does', async () => {
  const {time, actions} = counting(() => new Promise(() => {}))
  const lost = assert.rejects(actions.perform(command('timer', {seconds: 60}, 6000), {may: yes}))
  await time.advance(5000)
  await lost
})

test('an act that throws is unknown too', async () => {
  const {actions} = counting(() => Promise.reject(new Error('gone')))
  await assert.rejects(actions.perform(command('maps', {text: 'harbour'}), {may: yes}))
})

describe('open_url names no browser. browse with a browser that is not there names it and opens nothing', () => {
  test('open_url names no browser', async () => {
    const {seen, actions} = counting()
    await actions.perform(command('open_url', {address}), {may: yes})
    assert.deepEqual(seen, [{machine, action: 'open_url', address, operation: 'op_1'}])
  })

  test('browse with a browser that is not there names it and opens nothing', async () => {
    const {seen, actions} = counting({state: 'refused', say: 'Netscape is not installed.'})
    const answer = await actions.perform(command('browse', {app: 'Netscape', address}), {may: yes})
    assert.deepEqual([answer.outcome, answer.proof], ['failed', null])
    assert.deepEqual(
      seen.map(request => request.app),
      ['Netscape']
    )
  })
})

test('browse hands on the browser that was named, Safari too, and no other', async () => {
  for (const app of ['Safari', 'Firefox']) {
    const {seen, actions} = counting()
    await actions.perform(command('browse', {app, address}), {may: yes})
    assert.deepEqual(seen, [{machine, action: 'browse', app, address, operation: 'op_1'}])
  }
})

test('the work holds the device actions of a machine and no action of a phone alone', () => {
  const {actions} = counting()
  for (const type of ['open_url', 'browse', 'shortcut', 'session'])
    assert.ok(actions.actions.includes('devices.run.' + type), type)
  for (const type of ['reminder', 'ask_ai']) assert.ok(!actions.actions.includes('devices.run.' + type), type)
  assert.equal(actions.ready(command('launch', {app: 'Numbers'})), null)
  assert.equal(actions.ready({...command('launch', {app: 'Numbers'}), action: 'browser.act'}), 'unsupported')
})

const requester = {account: {id: 'account_1'}, workspace: 'ws_1'}
function kind({inventory = null, open = null} = {}) {
  const asked = []
  const made = machineKind({
    clock: clock({at: 5000}),
    inventory: id => {
      asked.push(['inventory', id])
      return inventory
    },
    open: (id, workspace) => {
      asked.push(['open', id, workspace])
      return open
    }
  })
  const read = (action, input) => made.read({}, {action, input, requester})
  return {asked, made, read}
}
const names = answer => answer.data.map(item => item.value.name)

test('apps.search and shortcuts.list read what the machine has told, and start no scan', () => {
  const {asked, read} = kind({inventory: {apps: ['Numbers', 'Notes'], shortcuts: ['Morning'], seenAt: 900}})
  const found = read('apps.search', {machine, text: 'num'})
  assert.deepEqual(names(found), ['Numbers'])
  assert.equal(found.data[0].at, 900)
  assert.deepEqual(names(read('shortcuts.list', {machine})), ['Morning'])
  assert.deepEqual(asked, [
    ['inventory', machine],
    ['inventory', machine]
  ])
})

test('a machine that has told nothing is machine_offline', () => {
  const {read} = kind()
  for (const action of ['apps.search', 'shortcuts.list', 'browser.list'])
    assert.deepEqual(read(action, {machine}), {ok: false, code: 'machine_offline'}, action)
})

test('a long list comes by pages that keep inside the page limit', () => {
  const apps = Array.from({length: 600}, (_, n) => 'Application number ' + String(n).padStart(4, '0'))
  const {read} = kind({inventory: {apps, shortcuts: [], seenAt: 1}})
  const first = read('apps.search', {machine})
  assert.ok(JSON.stringify(first.data).length <= 20000)
  assert.equal(first.omitted, 600 - first.data.length)
  const second = read('apps.search', {machine, cursor: first.cursor})
  assert.equal(names(second)[0], apps[first.data.length])
  assert.deepEqual(read('apps.search', {machine, cursor: 'x'}), {ok: false, code: 'invalid_input', at: 'cursor'})
})

const OPEN = {
  tabs: [{tab: 'tab_1', revision: 3, address}],
  beams: [
    {tab: 'key_1', beam: 'Home', address},
    {tab: 'key_2', beam: 'Home', address: null}
  ],
  flows: [{workflow: 'flow_1', name: 'Weekly order', revision: 2, address}]
}

describe('browser.list: open tabs with revision and address, attached Beam tabs and recordings. A private tab, one in the hands of the person and one of another workspace are not in it. A connection and a run that one started are refused with needs_person', () => {
  test('browser.list: open tabs with revision and address, attached Beam tabs and recordings', () => {
    const {read} = kind({open: OPEN})
    const answer = read('browser.list', {machine})
    assert.deepEqual(
      answer.data.map(item => [item.kind, item.author.kind, item.value]),
      [
        ['tab', 'external', {tab: 'tab_1', revision: 3, address}],
        ['tab', 'external', {tab: 'key_1', beam: 'Home', address}],
        ['recording', 'owner', {workflow: 'flow_1', name: 'Weekly order', revision: 2, address}]
      ]
    )
    // One that nobody has looked at since it changed is left out and counted.
    assert.equal(answer.omitted, 1)
  })
})

test('browser.list hands the workspace of the requester to open', () => {
  const {asked, read} = kind({open: OPEN})
  read('browser.list', {machine})
  assert.deepEqual(asked, [['open', machine, 'ws_1']])
})

test('what the reads answer is a RESULT that the engine takes', () => {
  const {read} = kind({open: OPEN})
  const {data, omitted} = read('browser.list', {machine})
  assert.ok(
    result({
      state: 'done',
      proof: 'read_back',
      ids: {operation: null, run: null, chat: null, receipt: null, cursor: null, omitted},
      steps: [],
      waiting: null,
      problem: null,
      next: null,
      repeated: null,
      error: false,
      data
    })
  )
})

test('the machine reads are one file of the products door, with no kind of a row and no change', () => {
  const {made} = kind()
  assert.deepEqual(made.kinds, [])
  assert.deepEqual(made.actions, ['apps.search', 'shortcuts.list', 'browser.list'])
  assert.deepEqual(made.change({}, {}), {ok: false, code: 'unsupported'})
  assert.equal(made.find({}, 'op_1'), null)
})
