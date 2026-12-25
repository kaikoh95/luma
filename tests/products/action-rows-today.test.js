import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {rowProblems} from '../../hub/action-registry.js'
import {todayRows} from '../../hub/action-rows-today.js'
import {effects, scopes, proofs, doors} from '../../hub/engine-contract.js'
import {render} from '../../scripts/action-tools.js'
import {registry} from '../support/gate.js'

const row = id => registry.action(id)
const chars = maxLength => ({type: 'string', maxLength})
const object = (properties, required) => ({type: 'object', properties, required, additionalProperties: false})
const steps = (properties, required) => ({
  type: 'array',
  items: object(properties, required),
  minItems: 1,
  maxItems: 20
})
const keys = {key: chars(64), separate_from: chars(64)}
const role = chars(32),
  name = chars(200)

// Contract R as changed by part 5g, copied as data.
const INPUTS = {
  'desktop.inspect': object({machine: chars(64), application: chars(120)}, ['machine', 'application']),
  'desktop.activate': object(
    {
      machine: chars(64),
      application: chars(120),
      goal: chars(2000),
      steps: steps({role, name}, ['role', 'name']),
      ...keys
    },
    ['machine', 'application', 'goal', 'steps', 'key']
  ),
  'screens.control': object({machine: chars(64), ...keys}, ['machine', 'key'])
}

test('each row of machine work has its typed and bounded fields', () => {
  for (const [id, input] of Object.entries(INPUTS)) assert.deepEqual(row(id).input, input, id)
})

test('each row of machine work has version 2', () => {
  for (const id of [...Object.keys(INPUTS), 'agents.delegate']) assert.equal(row(id).version, 2, id)
})

test('freeText is goal and steps where they are there, else empty', () => {
  for (const id of Object.keys(INPUTS))
    assert.deepEqual(
      row(id).freeText,
      ['goal', 'steps'].filter(field => field in row(id).input.properties),
      id
    )
})

test('desktop.inspect keeps its own review', () => {
  assert.deepEqual(row('desktop.inspect').review, {connection: 'press', owner: 'today'})
})

test('the tasks that a takeover must fit into have 600000 ms', () => {
  for (const id of ['desktop.activate', 'screens.control']) assert.equal(row(id).timeoutMs, 600000, id)
})

test('screens.control is offered in the turns of the owner, on a machine', () => {
  const {title, target, executors, exposure} = row('screens.control')
  assert.equal(title, 'Connect to a desktop')
  assert.deepEqual(
    {target, executors, agent: exposure.agent, models: exposure.models},
    {target: 'machine', executors: ['machine'], agent: 'person', models: 'owner-turns'}
  )
})

test('agents.delegate gets no fields and no model is offered it', () => {
  assert.deepEqual(row('agents.delegate').input.properties, {})
  assert.equal(row('agents.delegate').exposure.models, 'none')
})

test('every row of today still has every field and no problem', () => {
  assert.deepEqual(rowProblems(registry.actions, {effects, scopes, proofs, doors}), [])
  assert.ok(todayRows.some(row => row.id === 'screens.control'))
})

const M = 'machine_1'
const at = (id, input) => registry.validate(row(id), input)
const GOOD = {
  'desktop.inspect': {machine: M, application: 'Notes'},
  'desktop.activate': {machine: M, application: 'Notes', goal: 'Save it.', steps: [{role: 'button', name: 'Save'}]},
  'screens.control': {machine: M}
}

test('each row takes its good input', () => {
  for (const [id, input] of Object.entries(GOOD)) assert.equal(at(id, input).ok, true, id)
})

test('a wrong field is named in at', () => {
  const wrong = [
    ['desktop.inspect', {application: 'x'.repeat(121)}, 'application'],
    ['desktop.activate', {steps: []}, 'steps'],
    ['desktop.activate', {steps: [{role: 'r'.repeat(33), name: 'Save'}]}, 'steps.0.role']
  ]
  for (const [id, over, field] of wrong)
    assert.deepEqual(at(id, {...GOOD[id], ...over}), {ok: false, code: 'invalid_input', at: field}, id + ' ' + field)
  assert.deepEqual(at('screens.control', {}), {ok: false, code: 'invalid_input', at: 'machine'})
})

const sha = text => createHash('sha256').update(text).digest('hex')
test('hub/connector-tools.js is what the rows give, with 40 tools', () => {
  const shipped = readFileSync(new URL('../../hub/connector-tools.js', import.meta.url), 'utf8')
  assert.equal(sha(render()), sha(shipped))
  assert.equal(shipped.split('\n').filter(line => line.startsWith('{"name":')).length, 40)
})
