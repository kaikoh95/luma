// Contract 5.18, 3 and Contract 5.16, 3: keep, the marks and where a drawing came from, on a real host.
import assert from 'node:assert/strict'
import test from 'node:test'
import {Temporal} from '@js-temporal/polyfill'
import {command} from '../../hub/automation-rows.js'
import {findSource, sourceSha, workflowSource} from '../../hub/diagram-source.js'
import {deviceKeys} from '../../web/workspace-crypto.js'
import {runOpened} from '../support/journal-entries.js'
import {account, notesWorld, workspace} from '../support/notes-world.js'

const author = {kind: 'owner', id: account, label: 'none'}
const requester = {
  kind: 'coordinator',
  id: 'm-0',
  account: {id: account, standing: 'owner'},
  constellation: 'c-1',
  workspace,
  machine: 'm-0',
  grant: 'none',
  origin: 'none',
  author
}
const drawn = {
  nodes: [
    {id: 'A', kind: 'human', x: 0, y: 0, text: ''},
    {id: 'B', kind: 'luma', x: 0, y: 160, text: ''},
    {id: 'C', kind: 'rectangle', x: 0, y: 320, text: 'Do it', instructions: 'Do the thing'},
    {id: 'D', kind: 'result', x: 0, y: 480, text: ''}
  ],
  edges: [
    {id: 'E1', from: 'A', to: 'B', label: ''},
    {id: 'E2', from: 'B', to: 'C', label: ''},
    {id: 'E3', from: 'C', to: 'D', label: ''}
  ]
}
const iso = ms => Temporal.Instant.fromEpochMilliseconds(ms).toString({smallestUnit: 'millisecond'})
const template = {action: 'luma.ask', input: {text: 'Water the plants', references: [], machine: 'mac'}}
const fence = ['```luma-diagram', 'canvas 960 600', 'A box 10 10 132 64 "One"', '```'].join('\n')

async function automationsWorld(t) {
  const world = await notesWorld(t)
  const {host, clock, row, newId} = world
  const store = host.workspace
  const commandOf = (action, input, base = null) => ({
    operation: newId('op_'),
    requester,
    account,
    action,
    input,
    base,
    at: clock.now(),
    offered: ['luma.ask']
  })
  const keep = (action, input, base, self = 'mac') =>
    store.keep({account, self, command: commandOf(action, input, base)})
  const timing = {cadence: 'interval', firstAt: iso(clock.now() + 3600000), timeZone: 'UTC', minutes: 60}
  const schedule = async () => {
    const made = await keep('schedules.change', {op: 'create', name: 'Plants', timing, template})
    return made.id
  }
  const edits = () => host.view.rows('edits')
  const note = (id, text, extra = {}) =>
    store.submitLocal({
      account,
      device: 'mac',
      operation: newId('op_'),
      kind: 'note',
      id,
      base: null,
      change: {op: 'create', fields: {text}},
      on: null,
      ...extra
    })
  const from = id => row('notes', id).body.diagrams[0].from
  return {...world, store, commandOf, keep, timing, schedule, edits, note, from}
}

test('a lost answer of keep and the same call again: one revision and one edits row', async t => {
  const w = await automationsWorld(t)
  const command = w.commandOf('schedules.change', {op: 'create', name: 'Plants', timing: w.timing, template})
  const first = await w.store.keep({account, self: 'mac', command})
  w.clock.advance(1000)
  const again = await w.store.keep({account, self: 'mac', command: {...command, at: w.clock.now()}})
  assert.equal(first.outcome, 'applied')
  assert.deepEqual(again, {...first, outcome: 'already'})
  assert.equal(w.host.view.rows('schedules').length, 1)
  assert.equal(w.row('schedules', first.id).revision, 1)
  assert.equal(w.edits().length, 1)
  assert.deepEqual(
    [w.edits()[0].kind, w.edits()[0].item, w.edits()[0].device, w.edits()[0].revision],
    ['schedule', first.id, 'mac', 1]
  )
})

test('keep with withheld marks the row, a later one without it leaves the mark, and the same operation with another command is key_reused', async t => {
  const w = await automationsWorld(t)
  const command = {...w.commandOf('goals.change', {op: 'create', brief: 'Tidy'}), withheld: true}
  const held = await w.store.keep({account, command})
  assert.equal(w.row('goals', held.id).withheld, true)
  await w.keep('goals.change', {goal: held.id, op: 'start'}, 1)
  assert.equal(w.row('goals', held.id).withheld, true)
  const other = {...command, input: {op: 'create', brief: 'Sweep'}}
  assert.deepEqual(await w.store.keep({account, command: other}), {ok: false, code: 'key_reused'})
  assert.deepEqual(await w.keep('goals.change', {goal: held.id, op: 'stop'}, 7), {ok: false, code: 'stale_revision'})
  assert.equal(w.edits().length, 2)
})

test('marks: 12 rows of history, a cancelled slot stays through an edit', async t => {
  const w = await automationsWorld(t)
  const id = await w.schedule()
  await w.keep('workflows.activate', {schedule: id, on: true}, 1)
  const slot = iso(w.clock.now() + 2 * 3600000)
  await w.keep('schedules.change', {schedule: id, op: 'skip', slot}, 2)
  const marks = () => JSON.parse(w.host.view.text('timing_' + id).text)
  const history = Array.from({length: 15}, (_, i) => ({occurrence: 'occ_' + i, what: 'ran'}))
  await w.store.marks({schedule: id, change: before => ({...before, history})})
  assert.deepEqual(marks().history, history.slice(0, 12))
  await w.keep('schedules.change', {schedule: id, op: 'edit', timing: {...w.timing, minutes: 90}}, 2)
  assert.deepEqual(marks().cancelled, [slot])
  assert.equal(marks().history.length, 12)
  assert.equal(marks().from, iso(w.clock.now()))
})

test('the feed of a replica has no row of the three kinds', async t => {
  const w = await automationsWorld(t)
  const {publicKey} = await deviceKeys()
  for (const via of ['direct', 'relay']) await w.store.enrol({device: via, publicKey, via})
  await w.note('note-1', 'A note')
  const before = await w.store.feed({device: 'direct', account, workspace})
  await w.schedule()
  await w.keep('workflows.save', {name: 'Flow', prompt: 'Hello'})
  await w.keep('goals.change', {op: 'create', brief: 'Tidy'})
  for (const device of ['direct', 'relay'])
    for (const cursor of [0, before.next]) {
      const fed = await w.store.feed({device, account, workspace}, {cursor, line: before.line})
      assert.deepEqual(
        fed.rows.map(row => [row.table, row.id]),
        cursor ? [] : [['notes', 'note-1']]
      )
      assert.equal(fed.next, before.next + 3)
    }
})

test('an edit of a note hands before and find to diagrams: a copy names where it came from, and one from a note that the writer may not read has no from', async t => {
  const w = await automationsWorld(t)
  await w.note('first', fence, {withheld: true})
  assert.equal(w.from('first'), null)
  await w.note('copy', fence)
  const [drawing] = w.row('notes', 'first').body.diagrams
  assert.deepEqual(w.from('copy'), {kind: 'note', owner: 'first', diagram: drawing.id, revision: 1})

  // A relay does not read local work.
  const {publicKey} = await deviceKeys()
  await w.store.enrol({device: 'phone', publicKey, via: 'relay'})
  const other = fence.replace('One', 'Two')
  await w.note('hidden', other, {withheld: true})
  const submitted = await w.store.submit(
    {device: 'phone', account, workspace},
    {operation: 'op_phone', kind: 'note', id: 'theirs', change: {op: 'create', fields: {text: other}}}
  )
  assert.equal(submitted.outcome, 'applied')
  assert.equal(w.from('theirs'), null)

  // An edit keeps what a drawing that stands had.
  await w.note('copy', fence + '\nMore words', {
    base: 1,
    change: {op: 'edit', fields: {text: fence + '\nMore'}},
    on: {text: fence}
  })
  assert.equal(w.from('copy').owner, 'first')
})

test('a copy of the picture of a workflow in a note names that workflow in from, the same drawing gives the same source at every call, and a drawing that gives no picture is no match and no error', async t => {
  const w = await automationsWorld(t)
  const made = await w.keep('workflows.save', {name: 'Flow', prompt: '', drawn: JSON.stringify(drawn)})
  const source = workflowSource(w.row('automations', made.id).body.drawn)
  assert.ok(source.startsWith('```luma-diagram'))
  assert.ok(source.endsWith('```'))
  assert.equal(workflowSource(structuredClone(drawn)), workflowSource(drawn))
  await w.note('copy', source)
  assert.deepEqual(w.from('copy'), {kind: 'workflow', owner: made.id, diagram: 'main', revision: 1})

  const broken = {nodes: drawn.nodes, edges: [{id: 'E1', from: 'A', to: 'B'}]}
  assert.equal(workflowSource(broken), null)
  const row = w.row('automations', made.id)
  await w.put({table: 'automations', id: made.id, value: {...row, body: {...row.body, drawn: broken}}})
  const find = () => findSource(w.host.view, {account, sha: sourceSha('nothing'), mayRead: () => true})
  assert.equal(find(), null)
})

const goalOf = async w => (await w.keep('goals.change', {op: 'create', brief: 'Tidy'})).id

test('hold and done change an active schedule alone, start a planned goal alone, and resume raises attempt by one. Each keeps author, draftedBy, reviewed and every other field, and one from another status is refused at op', async t => {
  const w = await automationsWorld(t)
  const id = await w.schedule()
  const run = (action, input, row) =>
    command(w.host.view, {...w.commandOf(action, input, row.revision), newId: () => 'unused'})
  const refusedAt = (answer, at) => assert.deepEqual(answer, {ok: false, code: 'invalid_input', at})
  const schedule = () => w.row('schedules', id)
  for (const op of ['hold', 'done'])
    refusedAt(run('schedules.change', {schedule: id, op, reason: 'consent'}, schedule()), 'op')
  await w.keep('workflows.activate', {schedule: id, on: true}, 1)
  refusedAt(run('schedules.change', {schedule: id, op: 'hold', reason: 'tired'}, schedule()), 'reason')
  const drafted = {...schedule(), draftedBy: {kind: 'connection', id: 'conn', label: 'none'}}
  await w.put({table: 'schedules', id, value: drafted})
  for (const [op, status, reason] of [
    ['hold', 'paused', 'consent'],
    ['done', 'done', null]
  ]) {
    const {row} = run('schedules.change', {schedule: id, op, reason}, drafted)
    assert.deepEqual(row, {...drafted, revision: drafted.revision + 1, body: {...drafted.body, status, reason}})
  }

  const goal = await goalOf(w)
  const planned = w.row('goals', goal)
  refusedAt(run('goals.change', {goal, op: 'resume'}, planned), 'op')
  const started = run('goals.change', {goal, op: 'start'}, planned).row
  assert.deepEqual(started, {...planned, revision: 2, body: {...planned.body, status: 'active'}})
  await w.put({table: 'goals', id: goal, value: started})
  refusedAt(run('goals.change', {goal, op: 'start'}, started), 'op')
  const resumed = run('goals.change', {goal, op: 'resume'}, started).row
  assert.deepEqual(resumed, {...started, revision: 3, body: {...started.body, attempt: 2}})
})

test('resume beside a run of the goal that is not final is limit_reached, and the same resume again gives one revision and one attempt', async t => {
  const w = await automationsWorld(t)
  const goal = await goalOf(w)
  await w.keep('goals.change', {goal, op: 'start'}, 1)
  const open = run =>
    w.host.parts.journal.transact(() => ({entries: [runOpened({run, about: {kind: 'goal', id: goal}})], value: true}), {
      lane: 'owner',
      flush: true
    })
  const resume = w.commandOf('goals.change', {goal, op: 'resume'}, 2)
  const first = await w.store.keep({account, self: 'mac', command: resume})
  const again = await w.store.keep({account, self: 'mac', command: resume})
  assert.deepEqual(again, {...first, outcome: 'already'})
  assert.equal(w.row('goals', goal).revision, 3)
  assert.equal(w.row('goals', goal).body.attempt, 2)
  await open('run_1')
  assert.deepEqual(await w.keep('goals.change', {goal, op: 'resume'}, 3), {ok: false, code: 'limit_reached'})
})

test('a row of edits takes the kinds automation, schedule and goal, and refuses another word', async t => {
  const w = await automationsWorld(t)
  const edit = (id, kind, n) => {
    const value = {id, n, workspace, account, device: 'none', kind, item: 'x', base: null}
    const rest = {digest: sourceSha(id), outcome: 'applied', revision: 1, held: null, at: w.clock.now()}
    return w.put({table: 'edits', id, value: {...value, ...rest}})
  }
  for (const [i, kind] of ['automation', 'schedule', 'goal'].entries()) await edit('e' + i, kind, i + 1)
  await assert.rejects(edit('e9', 'universe', 9), /invalid_change/)
  assert.equal(w.edits().length, 3)
})

test("op classic writes a schedule and a goal of today's form with the ID and the chat that are handed in, a row that is not classic is refused, and a classic schedule that becomes active counts from now", async t => {
  const w = await automationsWorld(t)
  const today = {action: 'classic', today: {brief: 'Old'}}
  const input = {schedule: 's-1', op: 'classic', name: 'Old one', timing: w.timing, template: today, status: 'paused'}
  assert.equal((await w.keep('schedules.change', input)).id, 's-1')
  assert.equal(w.host.view.text('timing_s-1'), null)
  await w.keep('schedules.change', {...input, status: 'active'}, 1)
  const row = w.row('schedules', 's-1')
  assert.deepEqual(
    [row.title, row.body.status, row.body.consent, row.body.template],
    ['Old one', 'active', null, today]
  )
  assert.equal(JSON.parse(w.host.view.text('timing_s-1').text).from, iso(w.clock.now()))
  const goal = {goal: 'g-1', op: 'classic', brief: 'Old goal', status: 'active', classic: {chatId: 'chat-7'}}
  assert.equal((await w.keep('goals.change', goal)).id, 'g-1')
  assert.equal(w.row('goals', 'g-1').body.chat, 'chat-7')

  const at = (action, more, base) => command(w.host.view, {...w.commandOf(action, more, base), newId: () => 'n'})
  const refused = {ok: false, code: 'invalid_input', at: 'op'}
  const other = await w.schedule()
  assert.deepEqual(at('schedules.change', {...input, schedule: other}, 1), refused)
  assert.deepEqual(at('goals.change', {...goal, goal: await goalOf(w)}, 1), refused)
  assert.deepEqual(at('schedules.change', {schedule: 's-1', op: 'edit', name: 'New'}, 2), refused)
})

test('op forget makes a tombstone with the device and keeps body and marks, and a member who is removed leaves no workflow, goal, schedule or timing', async t => {
  const w = await automationsWorld(t)
  const id = await w.schedule()
  await w.keep('workflows.activate', {schedule: id, on: true}, 1)
  const before = w.row('schedules', id)
  const marks = w.host.view.text('timing_' + id).text
  await w.keep('schedules.change', {schedule: id, op: 'forget', device: 'phone'}, 2)
  const gone = w.row('schedules', id)
  assert.equal(gone.status, 'deleted')
  assert.deepEqual(gone.body, {...before.body, removed: {device: 'phone', at: w.clock.now()}})
  assert.equal(w.host.view.text('timing_' + id).text, marks)

  const member = '33333333-3333-4333-8333-333333333333'
  const theirs = (table, kind) => ({
    table,
    id: 'theirs-' + kind,
    value: {...gone, kind, id: 'theirs-' + kind, account: member, author: {kind: 'member', id: member, label: 'none'}}
  })
  const flow = await w.keep('workflows.save', {name: 'Flow', prompt: 'Hello'})
  const goal = await goalOf(w)
  await w.put(
    theirs('schedules', 'schedule'),
    {...theirs('goals', 'goal'), value: {...w.row('goals', goal), id: 'theirs-goal', account: member}},
    {
      ...theirs('automations', 'automation'),
      value: {...w.row('automations', flow.id), id: 'theirs-automation', account: member}
    }
  )
  await w.put({
    table: 'texts',
    id: 'timing_theirs-schedule',
    value: {...w.host.view.text('timing_' + id), id: 'timing_theirs-schedule'}
  })
  await w.store.forget(member)
  for (const table of ['automations', 'schedules', 'goals'])
    assert.ok(
      w.host.view.rows(table).every(row => row.account === account),
      table
    )
  assert.equal(w.host.view.text('timing_theirs-schedule'), null)
  assert.ok(w.host.view.text('timing_' + id))
})

test('withhold marks a workflow, a goal and a schedule and frees them again, and the feed of a relay brings nothing of it', async t => {
  const w = await automationsWorld(t)
  const flow = await w.keep('workflows.save', {name: 'Flow', prompt: 'Hello'})
  const ids = [
    ['automations', flow.id],
    ['schedules', await w.schedule()],
    ['goals', await goalOf(w)]
  ]
  const {publicKey} = await deviceKeys()
  await w.store.enrol({device: 'phone', publicKey, via: 'relay'})
  const channel = {device: 'phone', account, workspace}
  const before = await w.store.feed(channel)
  const edits = w.edits().length
  for (const [held, free, withheld] of [
    [ids.map(([, id]) => id), [], true],
    [[], ids.map(([, id]) => id), false]
  ]) {
    await w.store.withhold({account, held, free})
    for (const [table, id] of ids) assert.equal(w.row(table, id).withheld, withheld)
  }
  assert.equal(w.edits().length, edits)
  const fed = await w.store.feed(channel, {cursor: before.next, line: before.line})
  assert.deepEqual(fed.rows, [])
})

test('a workflow that the engine saves has one row of edits with its kind', async t => {
  const w = await automationsWorld(t)
  const made = await w.keep('workflows.save', {name: 'Flow', prompt: 'Hello'})
  const row = {...w.row('automations', made.id), revision: 2}
  const products = w.store.recorded({
    change: () => ({ok: true, changes: [{table: 'automations', id: row.id, value: row}]})
  })
  const result = products.change(w.host.view, {command: {operation: 'op_engine', digest: sourceSha('d')}})
  const added = result.changes.filter(change => change.table !== 'automations')
  assert.deepEqual(
    added.map(({table, value}) => [table, value.kind, value.item, value.revision, value.base]),
    [['edits', 'automation', row.id, 2, 1]]
  )
  await w.host.parts.journal.transact(() => ({changes: result.changes, value: true}), {lane: 'owner', flush: true})
})

test('a goal with a hold is neither started nor resumed, a budget may leave a field without a limit, and a run that is blocked without a reason still counts as going on', async t => {
  const w = await automationsWorld(t)
  const budget = {calls: 3, input: null, output: null}
  const made = await w.keep('goals.change', {op: 'create', brief: 'Tidy', budget})
  assert.deepEqual(w.row('goals', made.id).body.budget, budget)
  const at = (input, view = w.host.view) =>
    command(view, {...w.commandOf('goals.change', {goal: made.id, ...input}, 1), newId: () => 'n'})
  const restored = Object.create(w.host.view, {setting: {value: () => ({line: 'second'})}})
  assert.deepEqual(at({op: 'start'}, restored), {ok: false, code: 'stale_revision', at: 'hold'})
  const active = {...w.row('goals', made.id)}
  active.body = {...active.body, status: 'active'}
  await w.put({table: 'goals', id: made.id, value: active})
  assert.deepEqual(at({op: 'resume'}, restored), {ok: false, code: 'stale_revision', at: 'hold'})
  const paused = Object.create(w.host.view, {
    runsAbout: {value: () => ['run_1']},
    run: {value: () => ({state: 'blocked', reason: null})}
  })
  assert.deepEqual(at({op: 'resume'}, paused), {ok: false, code: 'limit_reached', at: 'goal'})
  assert.deepEqual(at({op: 'accept'}, paused), {ok: false, code: 'limit_reached', at: 'goal'})
})
