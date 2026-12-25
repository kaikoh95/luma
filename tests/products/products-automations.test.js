// Contract 5.18, 4: the actions of workflows, goals and schedules as a product of the engine. The store is made up
// in memory, and nothing here takes a model, a machine or a network.
import assert from 'node:assert/strict'
import test from 'node:test'
import {Temporal} from '@js-temporal/polyfill'
import {openRows} from '../../hub/action-registry.js'
import {sha} from '../../hub/engine-identity.js'
import {createProducts} from '../../hub/engine-products.js'
import {automationsKind} from '../../hub/products-automations.js'
import {agent, connection, createHarness, registry} from '../support/gate.js'

const start = Temporal.Instant.from('2027-01-01T00:00:00Z').epochMilliseconds
const iso = ms => Temporal.Instant.fromEpochMilliseconds(ms).toString({smallestUnit: 'millisecond'})
const hour = 3600000
const author = {kind: 'owner', id: 'acct', label: 'none'}
const drafter = {kind: 'connection', id: 'conn_a', label: 'none'}
const owner = {kind: 'coordinator', id: 'm-0', account: 'acct', machine: 'm-0', grant: 'none', origin: 'none'}
const connected = {kind: 'connection', id: 'conn_a', account: 'acct', machine: 'm-0', grant: 1}
connected.origin = {connection: 'conn_a', grant: 1}
const timing = {cadence: 'interval', firstAt: iso(start + hour), timeZone: 'UTC', minutes: 60}
const template = {action: 'luma.ask', input: {text: 'Water the plants', references: [], machine: 'mac'}}
const offered = ['luma.ask']

const node = (id, kind, y, fields = {}) => ({id, kind, x: 0, y, text: '', ...fields})
const edge = (id, from, to) => ({id, from, to, label: ''})
const drawing = (instructions = 'Do the thing') => ({
  nodes: [
    node('a', 'human', 0),
    node('b', 'luma', 160),
    node('c', 'rectangle', 320, {text: 'Do it', instructions}),
    node('d', 'result', 480)
  ],
  edges: [edge('e1', 'a', 'b'), edge('e2', 'b', 'c'), edge('e3', 'c', 'd')]
})
const step = (fields = {}) => ({title: 'Look', instructions: 'Look at it', machine: 'mac', provider: 'p', ...fields})

function world({drawn = null} = {}) {
  let now = start
  const tables = {}
  for (const name of ['automations', 'schedules', 'goals', 'drafts', 'texts', 'edits']) tables[name] = new Map()
  const settings = new Map()
  const view = {
    row: (table, id) => tables[table]?.get(id) ?? null,
    rows: table => [...(tables[table]?.values() ?? [])],
    text: id => tables.texts.get(id) ?? null,
    setting: name => settings.get(name) ?? null,
    lastHeld: () => null,
    connection: () => null,
    runsAbout: () => [],
    run: () => null
  }
  const products = createProducts({kinds: [automationsKind({clock: {now: () => now}, offered, drawn})]})
  let operations = 0
  // One change as the engine makes it: the rows it answers are applied only where it answers ok.
  function change(action, input, {actor = owner, base = null, apply = true} = {}) {
    const operation = 'op_' + String(++operations).padStart(8, '0')
    const command = {
      action,
      operation,
      digest: sha(operation),
      input,
      base,
      actor,
      requester: actor,
      workspace: 'ws',
      target: {kind: 'none', id: 'none', revision: null}
    }
    const by = actor.kind === 'connection' ? drafter : author
    const made = products.change(view, {command, item: null, author: by})
    if (made.ok && apply)
      for (const {table, id, value} of made.changes)
        value === null ? tables[table].delete(id) : tables[table].set(id, value)
    return {...made, operation}
  }
  const read = (action, input, allowed = () => true) => products.read(view, {action, input, allowed})
  const requester = {...owner, account: {id: 'acct', standing: 'owner'}, workspace: 'ws', author}
  const precheck = (action, input, target) =>
    products.precheck(view, {row: registry.action(action), input, target, requester, choice: null})
  const written = (made, table) => made.changes.find(c => c.table === table)?.value
  const save = (input, options) => change('workflows.save', input, options)
  const saved = (input = {name: 'Plants', drawn: JSON.stringify(drawing())}) => written(save(input), 'automations')
  const schedule = (input = {}) =>
    written(change('schedules.change', {op: 'create', name: 'Plants', timing, template, ...input}), 'schedules')
  const draft = (input, options = {}) => change('automations.draft', input, {actor: connected, ...options})
  const later = ms => (now += ms)
  const marks = id => JSON.parse(view.text('timing_' + id).text)
  return {view, tables, settings, products, change, read, precheck, written, save, saved, schedule, draft, later, marks}
}

test('draft by a connection, check, save by the owner: author is the owner, draftedBy the connection, and the revision has a digest that no old grant has', () => {
  const w = world()
  const old = w.saved({name: 'Old', drawn: JSON.stringify(drawing('Old words'))})
  const drafted = w.draft({name: 'Morning', steps: [step()]})
  assert.equal(drafted.ok, true)
  const draft = w.written(drafted, 'drafts')
  assert.equal(draft.draftOf, 'conn_a')
  assert.equal(draft.body.automation, 'new')
  assert.equal(draft.body.expires, start + 7 * 24 * hour)
  assert.equal(w.view.rows('automations').length, 1)

  const checked = w.read('automations.check', {draft: draft.id})
  assert.equal(checked.data[0].value.refused, null)

  const row = w.written(w.save({draft: draft.id}), 'automations')
  assert.deepEqual(row.author, author)
  assert.deepEqual(row.draftedBy, drafter)
  assert.equal(row.title, 'Morning')
  assert.notEqual(sha(row.body), sha(old.body))
})

test('the owner sees every step’s instructions whole before the save', () => {
  const w = world()
  const long = 'Look at everything. '.repeat(15).trim()
  const draft = w.written(w.draft({name: 'Long', steps: [step({instructions: long})]}), 'drafts')
  const {value} = w.read('automations.check', {draft: draft.id}).data[0]
  assert.ok(value.steps[0].instructions.endsWith(long))
  assert.equal(value.steps[0].machine, 'mac')
  assert.equal(value.steps[0].provider, 'p')
})

test('check with a missing machine, a loop and no result: the node and the reason, with ports that throw when they are touched', () => {
  const w = world()
  const none = () => assert.fail('a port was touched')
  const check = id => {
    const products = createProducts({kinds: [automationsKind({clock: {now: () => start}, offered, drawn: none})]})
    return products.read(w.view, {action: 'automations.check', input: {automation: id}, allowed: () => true}).data[0]
      .value
  }
  const flow = drawing()
  flow.nodes.splice(2, 0, node('m', 'machine', 240, {text: 'Shed', machineId: 'shed'}))
  flow.edges = [edge('e1', 'a', 'b'), edge('e2', 'b', 'm'), edge('e3', 'm', 'c'), edge('e4', 'c', 'd')]
  const there = w.saved({name: 'There', drawn: JSON.stringify(flow)})
  w.settings.set('machine_removed.shed', {at: start})
  const gone = check(there.id)
  assert.ok(gone.missing.some(found => found.node === 'c' && found.what === 'machine'))
  assert.ok(gone.missing.some(found => found.node === 'c' && found.what === 'provider'))

  // A drawing that does not run is one that was imported: it is kept as it stands.
  const broken = (name, drawn) => {
    const row = w.saved({name, drawn: JSON.stringify(drawing())})
    w.tables.automations.set(row.id, {...row, body: {...row.body, drawn, nodes: []}})
    return check(row.id)
  }
  const loop = drawing()
  loop.edges.push(edge('e4', 'c', 'b'))
  const looped = broken('Loop', loop)
  assert.equal(typeof looped.refused, 'string')
  assert.ok(looped.at.includes('c'))

  const open = drawing()
  open.nodes.pop()
  open.edges.pop()
  const unfinished = broken('Open', open)
  assert.equal(typeof unfinished.refused, 'string')
  assert.ok(unfinished.at.includes('c'))
  assert.deepEqual(unfinished.steps, [])
})

test('save starts nothing, activate starts nothing, and a start changes no row', () => {
  const w = world()
  const flow = w.save({name: 'Plants', drawn: JSON.stringify(drawing())})
  assert.deepEqual(
    flow.changes.map(c => c.table),
    ['automations']
  )
  const row = w.written(flow, 'automations')
  const made = w.schedule()
  const on = w.change('workflows.activate', {schedule: made.id, on: true}, {base: 1})
  assert.deepEqual(
    on.changes.map(c => c.table),
    ['schedules', 'texts']
  )
  const target = {kind: 'automation', id: row.id, revision: 1}
  assert.deepEqual(w.precheck('automations.run', {automation: row.id, revision: 1}, target), {ok: true})
  assert.equal(w.change('automations.run', {automation: row.id, revision: 1}).ok, false)
})

test('a connection that calls save, activate, schedules.change or goals.change is refused', () => {
  const h = createHarness()
  const calls = {
    'workflows.save': {name: 'A'},
    'workflows.activate': {schedule: 's', on: true},
    'schedules.change': {op: 'create'},
    'goals.change': {op: 'create'}
  }
  for (const [action, input] of Object.entries(calls)) {
    const answer = h.step(action, input, {requester: agent})
    assert.deepEqual([answer.ok, answer.code], [false, 'needs_person'], action)
    assert.equal(registry.schemaFor(action, {actions: new Set([action]), scopes: new Set(['owner'])}, connection), null)
  }
})

test('a base that is not the present revision: stale_revision', () => {
  const w = world()
  const row = w.saved()
  const made = w.schedule()
  const goal = w.written(w.change('goals.change', {op: 'create', brief: 'Tidy'}), 'goals')
  const stale = [
    ['workflows.save', {automation: row.id, name: 'Other'}],
    ['workflows.activate', {schedule: made.id, on: true}],
    ['schedules.change', {schedule: made.id, op: 'remove'}],
    ['goals.change', {goal: goal.id, op: 'cancel'}]
  ]
  for (const [action, input] of stale) {
    const answer = w.change(action, input, {base: 2})
    assert.deepEqual([answer.ok, answer.code, answer.at], [false, 'stale_revision', 'base'], action)
  }
})

test('workflows.save has fields and freeText and is out of the list of open rows (gate list 51)', () => {
  const row = registry.action('workflows.save')
  assert.equal(row.version, 2)
  assert.deepEqual(row.freeText, ['name', 'prompt', 'drawn'])
  assert.ok(!openRows(registry.actions).includes('workflows.save'))
  assert.equal(registry.validate(row, {name: 'A', drawn: 'x'.repeat(60000)}).ok, true)
  assert.equal(registry.validate(row, {drawn: 'x'.repeat(60001)}).at, 'drawn')
})

test('the tool list has the same 40 names', () => {
  const everything = {
    actions: new Set(registry.actions.map(row => row.id)),
    scopes: new Set(registry.actions.flatMap(row => [row.scope, row.second]))
  }
  assert.equal(registry.toolsFor(everything, 'local').length, 40)
})

test('automations.draft with a step that no drawing holds is invalid_input with the sentence of the drawing and at the step, and no draft is written', () => {
  const w = world()
  const input = {name: 'Big', steps: [step(), step({instructions: 'x'.repeat(401)})]}
  const target = {kind: 'automation', id: 'new', revision: null}
  for (const answer of [w.draft(input), w.precheck('automations.draft', input, target)]) {
    assert.equal(answer.ok, false)
    assert.equal(answer.code, 'invalid_input')
    assert.equal(answer.at, 'steps.1')
  }
  assert.ok(w.draft(input).say.length > 10)
  assert.equal(w.view.rows('drafts').length, 0)
})

test('activation of a schedule that has no slot left is invalid_input at timing, and it stays paused', () => {
  const w = world()
  const made = w.schedule({timing: {cadence: 'once', firstAt: iso(start + hour), timeZone: 'UTC'}})
  w.later(2 * hour)
  const answer = w.change('workflows.activate', {schedule: made.id, on: true}, {base: 1})
  assert.deepEqual([answer.code, answer.at], ['invalid_input', 'timing'])
  assert.equal(w.view.row('schedules', made.id).body.status, 'paused')
})

test('schedules.change and goals.change with op hold, done, start or resume are refused as invalid_input for the owner too', () => {
  for (const id of ['schedules.change', 'goals.change']) {
    const row = registry.action(id)
    for (const op of ['hold', 'done', 'start', 'resume', 'classic', 'forget'])
      assert.deepEqual(registry.validate(row, {op}), {ok: false, code: 'invalid_input', at: 'op'}, id + ' ' + op)
  }
})

test('an activation and a skip write the row timing_<schedule> in the same append as the answer, and a skip gives the schedule no new revision', () => {
  const w = world()
  const made = w.schedule()
  const on = w.change('workflows.activate', {schedule: made.id, on: true}, {base: 1})
  assert.equal(on.revision, 2)
  assert.equal(w.marks(made.id).from, iso(start))
  const slot = iso(start + 2 * hour)
  const skip = w.change('schedules.change', {schedule: made.id, op: 'skip', slot}, {base: 2})
  assert.deepEqual(
    skip.changes.map(c => c.table),
    ['schedules', 'texts']
  )
  assert.equal(skip.revision, 2)
  assert.deepEqual(w.marks(made.id).cancelled, [slot])
  // The row carries the operation, so the engine reads the change back.
  const back = w.products.readBack(
    {...w.view, operation: () => ({action: 'schedules.change'})},
    {operation: skip.operation, target: {kind: 'schedule', id: made.id}}
  )
  assert.equal(back.revision, 2)
})

test('a workflow whose stored fields differ from its drawing is refused at the start with invalid_input', () => {
  const w = world()
  const row = w.saved()
  const input = {automation: row.id, revision: 1}
  const target = {kind: 'automation', id: row.id, revision: 1}
  assert.deepEqual(w.precheck('automations.run', input, target), {ok: true})
  const nodes = row.body.nodes.map(n => (n.id === 'c' ? {...n, instructions: 'Other'} : n))
  w.tables.automations.set(row.id, {...row, body: {...row.body, nodes}})
  const answer = w.precheck('automations.run', input, target)
  assert.deepEqual([answer.ok, answer.code, answer.at], [false, 'invalid_input', 'automation'])
})

test('while the switch is off, a schedule or a goal that names a drawn workflow is unsupported, and with it on it is judged by it', () => {
  const w = world()
  const flow = w.saved()
  const named = {action: 'automations.run', input: {automation: flow.id, revision: 1}}
  const create = {op: 'create', name: 'Run it', timing, template: named}
  assert.equal(w.change('schedules.change', create).code, 'unsupported')
  assert.equal(w.change('goals.change', {op: 'create', brief: 'Do', automation: flow.id}).code, 'unsupported')

  const seen = []
  const on = world({
    drawn: (view, ask) => {
      seen.push(ask)
      return {ok: false, code: 'invalid_input', at: 'c'}
    }
  })
  const other = on.saved()
  const answer = on.change('schedules.change', {
    ...create,
    template: {...named, input: {automation: other.id, revision: 1}}
  })
  assert.deepEqual([answer.code, answer.at], ['invalid_input', 'c'])
  assert.deepEqual(seen, [{automation: other.id, revision: 1, digest: sha(other.body)}])
})

test('automations.list and read answer kind automation only, and read gives what the drawing holds', () => {
  const w = world()
  const row = w.saved()
  w.schedule()
  w.change('goals.change', {op: 'create', brief: 'Tidy'})
  const listed = w.read('automations.list', {})
  assert.deepEqual(
    listed.data.map(item => [item.kind, item.value.title]),
    [['automation', 'Plants']]
  )
  const {value} = w.read('automations.read', {automation: row.id}).data[0]
  assert.deepEqual(Object.keys(value), ['title', 'nodes', 'arrows', 'shared', 'author', 'draftedBy'])
  assert.equal(w.read('automations.read', {automation: row.id}, () => false).code, 'not_found')
  assert.equal(w.read('automations.read', {automation: row.id, revision: 7}).code, 'stale_revision')
})

test('a removed workflow is a tombstone, and a save that changes a draft of another one finds none', () => {
  const w = world()
  const row = w.saved()
  w.save({automation: row.id, remove: true}, {base: 1})
  assert.equal(w.view.row('automations', row.id).status, 'deleted')
  assert.equal(w.read('automations.read', {automation: row.id}).code, 'not_found')
  const draft = w.written(w.draft({name: 'D', steps: [step()]}), 'drafts')
  assert.equal(w.save({automation: row.id, draft: draft.id}, {base: 2}).code, 'not_found')
})

test('a draft of a workflow that stands takes its present revision', () => {
  const w = world()
  const row = w.saved()
  const input = {name: 'D', steps: [step()], automation: row.id}
  assert.equal(w.draft({...input, base_revision: 2}).code, 'stale_revision')
  const draft = w.written(w.draft({...input, base_revision: 1}), 'drafts')
  assert.deepEqual([draft.body.automation, draft.body.base], [row.id, 1])
})

test('a field that the schema cannot send as null is cleared by an empty one', () => {
  const w = world()
  const goal = w.written(
    w.change('goals.change', {op: 'create', brief: 'Tidy', evidence: 'A list', budget: {calls: 3}, deadline: 2e12}),
    'goals'
  )
  assert.deepEqual(goal.body.budget, {calls: 3, input: null, output: null})
  const cleared = w.written(
    w.change('goals.change', {goal: goal.id, op: 'edit', evidence: '', budget: {}, pin: {}, deadline: 0}, {base: 1}),
    'goals'
  )
  const {evidence, budget, pin, deadline} = cleared.body
  assert.deepEqual([evidence, budget, pin, deadline], [null, null, null, null])
})

test('a save, an activation or a change that command refuses is refused by precheck with the same code and at, for a name in use, a stale base and a hold', () => {
  const w = world()
  const row = w.saved()
  const made = w.schedule()
  const same = (action, input, base, expected) => {
    const spec = registry.action(action)
    const target = registry.targetOf(spec, input)
    const early = w.precheck(action, input, {...target, revision: base})
    const late = w.change(action, input, {base, apply: false})
    for (const answer of [early, late]) assert.deepEqual([answer.ok, answer.code, answer.at], expected, action)
  }
  same('workflows.save', {name: 'plants', prompt: 'Hi'}, null, [false, 'invalid_input', 'name'])
  same('workflows.save', {automation: row.id, prompt: 'Hi'}, 2, [false, 'stale_revision', 'base'])
  w.settings.set('restored', {line: 'second'})
  same('workflows.activate', {schedule: made.id, on: true}, 1, [false, 'stale_revision', 'hold'])
  w.settings.delete('restored')
  assert.deepEqual(
    w.precheck('goals.change', {op: 'create', brief: 'Tidy'}, {kind: 'goal', id: 'new', revision: null}),
    {
      ok: true
    }
  )
})

test('a save from a draft takes the draft’s row away, and a second save from it is not_found at draft', () => {
  const w = world()
  const draft = w.written(w.draft({name: 'Morning', steps: [step()]}), 'drafts')
  const made = w.save({draft: draft.id})
  assert.deepEqual(
    made.changes.filter(c => c.table === 'drafts'),
    [{table: 'drafts', id: draft.id, value: null}]
  )
  assert.equal(w.view.row('drafts', draft.id), null)
  const again = w.save({draft: draft.id})
  assert.deepEqual([again.ok, again.code, again.at], [false, 'not_found', 'draft'])
})

test('goals.list and schedules.list give what the reader may read, and schedules say when they run next', () => {
  const w = world()
  w.view.heads = w.view.rows
  const made = w.schedule()
  w.tables.schedules.set(made.id, {...made, body: {...made.body, status: 'active'}})
  w.tables.goals.set('goal_1', {
    id: 'goal_1',
    kind: 'goal',
    revision: 1,
    status: 'known',
    title: 'Inbox',
    author: {kind: 'owner', id: 'acct', label: 'none'},
    restrictedTo: 'none',
    body: {brief: 'Empty the inbox', evidence: 'Nothing is unread', status: 'active', attempt: 2}
  })
  const [goal] = w.read('goals.list', {text: 'inbox'}).data
  assert.deepEqual([goal.value.brief, goal.value.state, goal.value.attempt], ['Empty the inbox', 'active', 2])
  const [schedule] = w.read('schedules.list', {}).data
  assert.deepEqual([schedule.value.asks, schedule.value.next], ['Water the plants', iso(start + hour)])
  assert.deepEqual(w.read('goals.list', {}, () => false).data, [])
  assert.deepEqual(w.read('goals.list', {goal: 'other'}).data, [])
})
