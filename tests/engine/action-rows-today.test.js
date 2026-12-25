import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createRegistry, registry, rowProblems, toolRows} from '../../hub/action-registry.js'
import {todayRows} from '../../hub/action-rows-today.js'
import {doors, effects, proofs, scopes} from '../../hub/engine-contract.js'
import {actions} from '../support/today-actions.js'

// Rows and tools hold text for a model, so a check compares IDs, words and hashes only.
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const rows = [...toolRows, ...todayRows]
const full = createRegistry(rows)
const everything = {actions: new Set(rows.map(row => row.id)), scopes: new Set(scopes)}
const owner = {kind: 'coordinator', origin: 'none', account: {id: 'a', standing: 'owner'}}
const origin = {connection: 'conn_a', grant: 1}
const connection = {kind: 'connection', origin, account: {id: 'a', standing: 'owner'}}

test('everything Luma can do today has a row, and every row stands in that list, but for undo and the change of a goal', () => {
  const ids = new Set(rows.map(row => row.id))
  const listed = new Set(actions.map(action => action.registry))
  assert.deepEqual(
    actions.filter(action => !ids.has(action.registry)).map(action => action.id),
    []
  )
  assert.deepEqual(
    [...ids].filter(id => !listed.has(id)),
    ['devices.list', 'devices.unpair', 'goals.list', 'schedules.list', 'goals.change', 'notes.undo', 'workflows.choose']
  )
})

test('the tool rows and the rows of today together have no fault and no ID twice', () => {
  assert.deepEqual(rowProblems(rows, {effects, scopes, proofs, doors}), [])
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length)
})

test('adding the rows of today leaves the 40 published tools as they were', () => {
  const before = registry.toolsFor(everything, 'local')
  const after = full.toolsFor(everything, 'local')
  assert.equal(after.length, 40)
  assert.equal(hash(after), hash(before), 'the published tools changed')
})

test("each action of today is offered to every turn, to the owner's turns or to none, as the contract lists it", () => {
  const every = [
    'browser.read',
    'browser.act',
    'beam.read',
    'beam.act',
    'beam.replay',
    'data.save',
    'desktop.inspect',
    'desktop.activate'
  ]
  const ownerTurns = [
    'luma.navigate',
    'skills.use',
    'connectors.call',
    'workflows.save',
    'browser.list',
    'beam.manage',
    'screens.control',
    // Contract 6.8: the command in words, for the owner's own turns.
    'machines.command'
  ]
  const none = [
    'agents.delegate',
    'followups.queue',
    'clipboard.history',
    'notes.preview',
    'goals.routine',
    'internal.relay',
    'questions.answer',
    'approvals.answer',
    'providers.answer_prompt',
    'handoffs.take_over',
    'handoffs.standing_approval',
    'chats.type',
    'chats.manage',
    'files.import',
    'files.export',
    'sessions.control',
    'timers.list',
    'timers.change',
    'workflows.choose',
    'workflows.activate',
    'schedules.change',
    'providers.manage',
    'history.read',
    'beam.record',
    'screens.view',
    'phone.preview',
    'notes.publish',
    'items.edit',
    'items.delete',
    'media.capture',
    'tools.manage',
    'universe.write',
    'trust.manage',
    'settings.change',
    'coordinator.manage'
  ]
  const today = new Set(todayRows.map(row => row.id))
  assert.deepEqual([...today].sort(), [...every, ...ownerTurns, ...none].sort())
  const offeredTo = requester =>
    full
      .summaryFor(everything, requester)
      .map(item => item.id)
      .filter(id => today.has(id))
      .sort()
  assert.deepEqual(offeredTo(owner), [...every, ...ownerTurns].sort())
  assert.deepEqual(offeredTo(connection), [...every].sort())
})

test('the command in free words is offered to no connection', () => {
  const behind = {kind: 'run', origin, account: {id: 'a', standing: 'owner'}}
  for (const requester of [connection, behind]) {
    assert.ok(!full.summaryFor(everything, requester).some(item => item.id === 'machines.command'))
    assert.ok(full.schemaFor('machines.command', everything, requester) === null, 'machines.command has a schema')
  }
  for (const door of doors)
    assert.ok(!full.toolsFor(everything, door).some(tool => tool.actions.includes('machines.command')), door)
})

test('each action of today that stays with a person has the scope owner and no open door', () => {
  const person = todayRows.filter(row => row.exposure.agent === 'person')
  assert.ok(person.length > 0)
  const open = person.filter(row => row.scope !== 'owner' || doors.some(door => row.door[door] !== 'no'))
  assert.deepEqual(
    open.map(row => row.id),
    []
  )
})

test('saving, activating and running a workflow are three separate actions', () => {
  const three = [
    ['workflow.save', 'workflows.save', 'commit'],
    ['workflow.activate', 'workflows.activate', 'commit'],
    ['workflow.run', 'automations.run', 'execute']
  ]
  for (const [today, id, effect] of three) {
    assert.equal(actions.find(action => action.id === today)?.registry, id)
    assert.equal(full.action(id)?.effect, effect, id)
  }
  assert.equal(new Set(three.map(([, id]) => id)).size, 3)
})

const step = {op: 'click', role: 'button', name: 'Go'}
const task = {
  machine: 'machine-1',
  tab: 'tab-1',
  revision: 4,
  address: 'https://site.example/',
  goal: 'Open the page',
  steps: [step]
}

test('a tab task with no step, 21 steps or an unknown kind of step or role is refused with its place', () => {
  const answer = steps => full.validate(full.action('browser.act'), {...task, steps})
  const refused = at => ({ok: false, code: 'invalid_input', at})
  assert.equal(answer([step]).ok, true)
  assert.equal(answer(Array(20).fill(step)).ok, true)
  assert.deepEqual(answer([]), refused('steps'))
  assert.deepEqual(answer(Array(21).fill(step)), refused('steps'))
  assert.deepEqual(answer([{...step, op: 'drag'}]), refused('steps.0.op'))
  assert.deepEqual(answer([step, {...step, role: 'slider'}]), refused('steps.1.role'))
})

test('a tab task has its tab with its revision as the target', () => {
  assert.deepEqual(full.targetOf(full.action('browser.act'), task), {kind: 'tab', id: 'tab-1', revision: 4})
})
