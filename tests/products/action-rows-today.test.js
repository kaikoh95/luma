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
const word = values => ({type: 'string', enum: values, maxLength: Math.max(...values.map(value => value.length))})
const int = (minimum, maximum) => ({type: 'integer', minimum, maximum})
const revision = int(1, Number.MAX_SAFE_INTEGER)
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
  'browser.read': object({machine: chars(64), tab: chars(64), revision, address: chars(2000)}, [
    'machine',
    'tab',
    'address'
  ]),
  'beam.read': object({machine: chars(64), tab: chars(64), address: chars(2000), cursor: chars(512)}, [
    'machine',
    'tab',
    'address'
  ]),
  'beam.act': object(
    {
      machine: chars(64),
      tab: chars(64),
      address: chars(2000),
      goal: chars(2000),
      steps: steps({op: word(['click', 'fill']), role, name, text: chars(180)}, ['op', 'role', 'name']),
      ...keys
    },
    ['machine', 'tab', 'address', 'goal', 'steps', 'key']
  ),
  'beam.replay': object(
    {
      machine: chars(64),
      tab: word(['new']),
      workflow: chars(64),
      revision,
      address: chars(2000),
      from: int(0, 35),
      ...keys
    },
    ['machine', 'tab', 'workflow', 'revision', 'address', 'key']
  ),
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
  'screens.control': object({machine: chars(64), ...keys}, ['machine', 'key']),
  'beam.manage': object({machine: chars(64), browser: chars(32), ...keys}, ['machine', 'browser', 'key']),
  'browser.list': object({machine: chars(64)}, ['machine'])
}

test('each row of machine work has its typed and bounded fields', () => {
  for (const [id, input] of Object.entries(INPUTS)) assert.deepEqual(row(id).input, input, id)
})

test('each changed row has version 2, browser.list is new at 1, and browser.act keeps 2', () => {
  const versions = Object.fromEntries(Object.keys(INPUTS).map(id => [id, row(id).version]))
  assert.deepEqual(versions, {
    ...Object.fromEntries(Object.keys(INPUTS).map(id => [id, 2])),
    'browser.list': 1
  })
  assert.equal(row('browser.act').version, 2)
  assert.equal(row('agents.delegate').version, 2)
})

test('freeText is goal and steps where they are there, else empty', () => {
  for (const id of [...Object.keys(INPUTS), 'browser.act'])
    assert.deepEqual(
      row(id).freeText,
      ['goal', 'steps'].filter(field => field in row(id).input.properties),
      id
    )
})

test('the reviews: reads of an open tab need no press of the owner, desktop.inspect keeps its own', () => {
  for (const id of ['browser.read', 'beam.read'])
    assert.deepEqual(row(id).review, {connection: 'press', owner: 'none'}, id)
  assert.deepEqual(row('desktop.inspect').review, {connection: 'press', owner: 'today'})
})

test('the tasks that a takeover must fit into have 600000 ms', () => {
  for (const id of ['browser.act', 'beam.act', 'desktop.activate', 'screens.control', 'beam.manage', 'beam.replay'])
    assert.equal(row(id).timeoutMs, 600000, id)
})

test('screens.control and beam.manage are offered in the turns of the owner, on a machine', () => {
  assert.equal(row('screens.control').title, 'Connect to a desktop')
  assert.equal(row('beam.manage').title, 'Set up Beam')
  for (const id of ['screens.control', 'beam.manage']) {
    const {target, executors, exposure} = row(id)
    assert.deepEqual(
      {target, executors, agent: exposure.agent, models: exposure.models},
      {target: 'machine', executors: ['machine'], agent: 'person', models: 'owner-turns'},
      id
    )
  }
})

test('browser.list is a read of the coordinator that stays with the owner', () => {
  const {effect, executors, target, retry, review, exposure} = row('browser.list')
  assert.deepEqual(
    {effect, executors, target, retry, owner: review.owner, agent: exposure.agent, models: exposure.models},
    {
      effect: 'read',
      executors: ['coordinator'],
      target: 'machine',
      retry: 'safe',
      owner: 'none',
      agent: 'person',
      models: 'owner-turns'
    }
  )
})

test('agents.delegate gets no fields and no model is offered it', () => {
  assert.deepEqual(row('agents.delegate').input.properties, {})
  assert.equal(row('agents.delegate').exposure.models, 'none')
})

test('every row of today still has every field and no problem', () => {
  assert.deepEqual(rowProblems(registry.actions, {effects, scopes, proofs, doors}), [])
  assert.ok(todayRows.some(row => row.id === 'browser.list'))
})

const M = 'machine_1'
const at = (id, input) => registry.validate(row(id), input)
const GOOD = {
  'browser.read': {machine: M, tab: 'tab_1', revision: 3, address: 'https://shop.example.com/cart'},
  'beam.read': {machine: M, tab: 'key_1', address: 'https://shop.example.com/cart'},
  'beam.act': {
    machine: M,
    tab: 'new',
    address: 'https://shop.example.com/cart',
    goal: 'Send the form.',
    steps: [{op: 'fill', role: 'textbox', name: 'Name', text: 'Ada'}]
  },
  'beam.replay': {
    machine: M,
    tab: 'new',
    workflow: 'flow_1',
    revision: 1,
    address: 'https://shop.example.com/',
    from: 0
  },
  'desktop.inspect': {machine: M, application: 'Notes'},
  'desktop.activate': {machine: M, application: 'Notes', goal: 'Save it.', steps: [{role: 'button', name: 'Save'}]},
  'screens.control': {machine: M},
  'beam.manage': {machine: M, browser: 'chrome'},
  'browser.list': {machine: M}
}

test('each row takes its good input', () => {
  for (const [id, input] of Object.entries(GOOD)) assert.equal(at(id, input).ok, true, id)
})

test('a wrong field is named in at', () => {
  const wrong = [
    ['browser.read', {revision: 0}, 'revision'],
    ['beam.read', {address: 'x'.repeat(2001)}, 'address'],
    ['beam.act', {steps: [{op: 'press', role: 'textbox', name: 'Name'}]}, 'steps.0.op'],
    ['beam.act', {steps: [{op: 'fill', role: 'textbox', name: 'Name', text: 'x'.repeat(181)}]}, 'steps.0.text'],
    ['beam.act', {goal: 'x'.repeat(2001)}, 'goal'],
    ['beam.replay', {tab: 'key_1'}, 'tab'],
    ['beam.replay', {from: 36}, 'from'],
    ['desktop.inspect', {application: 'x'.repeat(121)}, 'application'],
    ['desktop.activate', {steps: []}, 'steps'],
    ['desktop.activate', {steps: [{role: 'r'.repeat(33), name: 'Save'}]}, 'steps.0.role'],
    ['beam.manage', {browser: 'x'.repeat(33)}, 'browser']
  ]
  for (const [id, over, field] of wrong)
    assert.deepEqual(at(id, {...GOOD[id], ...over}), {ok: false, code: 'invalid_input', at: field}, id + ' ' + field)
  assert.deepEqual(at('screens.control', {}), {ok: false, code: 'invalid_input', at: 'machine'})
})

test('browser.read refuses a cursor as invalid_input', () => {
  assert.equal(at('browser.read', {...GOOD['browser.read'], cursor: 'p1.1'}).code, 'invalid_input')
})

const sha = text => createHash('sha256').update(text).digest('hex')
test('the bytes of the 36 tool schemas are those of before, but for data_query', () => {
  const shipped = readFileSync(new URL('../../hub/connector-tools.js', import.meta.url), 'utf8')
  assert.equal(sha(render()), sha(shipped))
  const lines = shipped.split('\n')
  assert.equal(lines.filter(line => line.startsWith('{"name":')).length, 36)
  const unchanged = lines.filter(
    line => !line.startsWith('export const revision=') && !line.startsWith('{"name":"data_query"')
  )
  assert.equal(sha(unchanged.join('\n')), '64ea982d2977a68ab151cd2a167bdc2003f26fa29cde4bc6eecc9c77a23451e2')
})
