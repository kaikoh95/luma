// Two Universes with the same words in everything: a run in one reaches its own only (hub/universe-reach.js).
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHistory} from '../../hub/chat-history.js'
import {sha} from '../../hub/engine-identity.js'
import {automationsKind} from '../../hub/products-automations.js'
import {chatsKind} from '../../hub/products-chats.js'
import {universesKind} from '../../hub/products-universes.js'
import {projectGraph} from '../../hub/universe-rows.js'
import {createWorld, ids, machineList, row, stepNode, resultNode, workflow} from '../support/world.js'

const uuid = (group, n) => group + '-1111-4111-8111-' + String(n).padStart(12, '0')
const home = uuid('11111111', 1),
  work = uuid('11111111', 2),
  gone = uuid('11111111', 3)
const entryId = n => uuid('22222222', n)
const entry = (n, title, text, more = {}) => ({
  id: entryId(n),
  title,
  text,
  themes: [],
  tags: [],
  use: 'reference',
  apply: 'relevant',
  ...more
})
const standing = (n, text) => entry(n, 'Rule ' + n, text, {use: 'instruction', apply: 'always', global: true})
const lesson = (n, text) => entry(n, 'Lesson ' + n, text, {learning: {action: 'Added', kind: 'preference'}})

const {rows} = projectGraph({
  graph: {
    entries: [
      entry(1, 'kestrel', 'kestrel HOME-ENTRY'),
      standing(2, 'HOME-RULE'),
      lesson(3, 'HOME-LESSON'),
      entry(4, 'kestrel nest', 'kestrel EVERY-ENTRY', {everywhere: true})
    ],
    universes: [
      {id: work, name: 'Work', entries: [entry(11, 'kestrel', 'kestrel WORK-ENTRY'), standing(12, 'WORK-RULE')]}
    ]
  },
  version: '1',
  origin: 'local',
  scope: 'luma-local:' + home,
  account: ids.account,
  workspace: ids.workspace,
  machine: ids.coordinator,
  was: () => null,
  credential: () => false,
  digest: sha
})

const notes = {home: uuid('0e000000', 1), work: uuid('0e000000', 2)}
const note = (id, mark, universe) =>
  row('note', id, 'kestrel ' + mark, {text: 'kestrel ' + mark, diagrams: [], published: null}, {universe})
const goal = (id, mark, universe) =>
  row(
    'goal',
    id,
    'kestrel ' + mark,
    {
      classic: null,
      status: 'active',
      attempt: 1,
      brief: 'kestrel ' + mark,
      evidence: 'x',
      references: [],
      budget: {},
      requester: {origin: 'none'},
      automation: null
    },
    {universe}
  )
const schedule = (id, mark, universe) =>
  row(
    'schedule',
    id,
    'kestrel ' + mark,
    {
      status: 'paused',
      reason: null,
      timing: {cadence: 'once', firstAt: '2030-01-01T09:00:00.000Z', timeZone: 'UTC'},
      template: {action: 'luma.ask', input: {text: 'kestrel ' + mark, references: []}},
      requester: {origin: 'none'}
    },
    {universe}
  )
const flowOf = (n, title, universe, step = {}) => ({
  ...workflow(uuid('f1000000', n), [
    stepNode('a', ids.desk, 'claude', {instructions: 'Plan the kestrel.', ...step}),
    resultNode('z')
  ]),
  title,
  universe
})

const homeFlow = flowOf(1, 'kestrel HOME-FLOW', 'none')
const workFlow = flowOf(2, 'kestrel WORK-FLOW', work)
// The person put a note and a workflow of the first Universe into the steps of this one with @.
const namingFlow = flowOf(3, 'Naming', work, {references: [{kind: 'note', id: notes.home, revision: 1}]})
const goneFlow = flowOf(4, 'Gone', gone)

const HOME = /HOME-/

// The shipped lists and reads of automations. A start takes these small workflows without a drawing of their own.
function automations(clock) {
  const kind = automationsKind({clock, offered: []})
  const precheck = (view, request) => (request.row.id === 'automations.run' ? {ok: true} : kind.precheck(view, request))
  return {...kind, precheck}
}

async function open(t, more = {}) {
  const [hub, desk, laptop] = machineList()
  const both = {...desk.providers[0], holds: ['reasoning-only', 'machine-run']}
  const history = createHistory({local: {has: () => false, away: () => false}, machine: ids.coordinator})
  const world = await createWorld({
    machines: [{...desk, providers: [both]}, hub, laptop],
    rows: {
      universes: rows,
      notes: [note(notes.home, 'HOME-NOTE', 'none'), note(notes.work, 'WORK-NOTE', work)],
      goals: [goal('goal_h', 'HOME-GOAL', 'none'), goal('goal_w', 'WORK-GOAL', work)],
      schedules: [schedule('schedule_h', 'HOME-SCHEDULE', 'none'), schedule('schedule_w', 'WORK-SCHEDULE', work)],
      automations: [homeFlow, workFlow, namingFlow, goneFlow]
    },
    kinds: clock => [universesKind({clock}), automations(clock), chatsKind({clock, history})],
    ...more
  })
  t.after(() => world.close())
  return world
}

const sent = world => JSON.stringify(world.models.calls.map(call => call.parts))
const inWork = (world, text, more = {}) => world.start('luma.ask', {text, ...more}, {universe: work})

// The tools that a program calls inside the step of a workflow, and what it got back.
async function bridged(t, flow, calls) {
  const world = await open(t)
  world.machines.script({
    events: [
      ...calls.map(([tool, input]) => ({type: 'tool', tool, input})),
      {type: 'report', text: 'done', outcome: 'reported', files: []}
    ]
  })
  await world.done(world.start('automations.run', {automation: flow.id, revision: 1}))
  await world.settle()
  assert.equal(world.machines.bridged.length, calls.length)
  return {world, replies: world.machines.bridged.map(reply => JSON.stringify(reply))}
}

test('what goes along by itself is of the run’s Universe, and what is used everywhere', async t => {
  const world = await open(t, {lines: [{text: 'Here.'}]})
  await inWork(world, 'Where is the kestrel?', {answer_only: true})
  const given = sent(world)
  for (const mark of ['WORK-ENTRY', 'WORK-RULE', 'WORK-NOTE', 'kestrel nest']) assert.match(given, RegExp(mark))
  assert.doesNotMatch(given, HOME)
})

test('a run of the first Universe gets nothing of another', async t => {
  const world = await open(t, {lines: [{text: 'Here.'}]})
  await world.ask('Where is the kestrel?', {answer_only: true})
  const given = sent(world)
  assert.match(given, /HOME-ENTRY/)
  assert.match(given, /HOME-RULE/)
  assert.doesNotMatch(given, /WORK-/)
})

test('a model’s search finds nothing of another Universe', async t => {
  const look = {name: 'look_up', input: {kind: 'context', query: 'kestrel'}}
  const world = await open(t, {lines: [{use: [look]}, {text: 'Here.'}]})
  await inWork(world, 'Look.', {answer_only: true})
  assert.equal(world.models.calls.length, 2)
  assert.doesNotMatch(sent(world), HOME)
})

test('over the bridge nothing of another Universe is listed, found, read or named as a target', async t => {
  const {replies} = await bridged(t, workFlow, [
    ['notes_search', {text: 'kestrel'}],
    ['universe_search', {text: 'kestrel'}],
    ['goals_list', {}],
    ['schedules_list', {}],
    ['automations_list', {}],
    ['notes_read', {note: notes.home}],
    ['universe_read', {universe: home, entry: entryId(1)}],
    ['automations_read', {automation: homeFlow.id}]
  ])
  const all = replies.join('')
  for (const mark of ['WORK-NOTE', 'WORK-ENTRY', 'WORK-GOAL', 'WORK-SCHEDULE', 'WORK-FLOW', 'EVERY-ENTRY'])
    assert.match(all, RegExp(mark))
  assert.doesNotMatch(all, HOME)
  for (const reply of replies.slice(5)) assert.match(reply, /not_found/)
})

test('the chats that a model lists and reads are those of the run’s Universe', async t => {
  const world = await open(t, {lines: [{text: 'Here.'}, {text: 'There.'}]})
  const first = await world.ask('HOME-CHAT', {answer_only: true})
  const second = await inWork(world, 'WORK-CHAT', {answer_only: true})
  world.machines.script({
    events: [
      {type: 'tool', tool: 'chats_list', input: {}},
      {type: 'tool', tool: 'chats_read', input: {chat: first.ids.chat}},
      {type: 'tool', tool: 'chats_read', input: {chat: second.ids.chat}},
      {type: 'report', text: 'done', outcome: 'reported', files: []}
    ]
  })
  await world.done(world.start('automations.run', {automation: workFlow.id, revision: 1}))
  await world.settle()
  const [list, other, own] = world.machines.bridged.map(reply => JSON.stringify(reply))
  assert.match(list, /WORK-CHAT/)
  assert.doesNotMatch(list, HOME)
  assert.match(other, /not_found/)
  assert.match(own, /WORK-CHAT/)
  // A connected program by itself keeps what its grant gives.
  const held = await world.done(world.start('chats.list.own', {}, {by: world.agent}))
  assert.equal(held.state, 'done')
})

test('@ brings one item across, and not its neighbours', async t => {
  const world = await open(t, {lines: [{text: 'Here.'}]})
  await inWork(world, 'Read this.', {answer_only: true, references: [{kind: 'note', id: notes.home, revision: 1}]})
  const given = sent(world)
  assert.match(given, /HOME-NOTE/)
  assert.doesNotMatch(given, /HOME-(ENTRY|RULE|LESSON|GOAL|SCHEDULE|FLOW)/)
})

test('what the person put into a workflow’s own step with @ is reached by its runs', async t => {
  const {world, replies} = await bridged(t, namingFlow, [
    ['notes_read', {note: notes.home}],
    ['goals_list', {}]
  ])
  assert.match(replies[0], /HOME-NOTE/)
  assert.doesNotMatch(replies[1], HOME)
  assert.match(JSON.stringify(world.machines.launches.at(-1).launch.inputs), /HOME-NOTE/)
})

test('a run whose Universe is gone gets nothing', async t => {
  const {world, replies} = await bridged(t, goneFlow, [
    ['notes_search', {text: 'kestrel'}],
    ['universe_search', {text: 'kestrel'}],
    ['goals_list', {}]
  ])
  const {launch} = world.machines.launches.at(-1)
  const all = JSON.stringify([replies, launch.guidance, launch.inputs])
  assert.doesNotMatch(all, /(HOME|WORK|EVERY)-/)
})

test('a press by the person is not narrowed', async t => {
  const world = await open(t)
  const read = await world.done(world.start('notes.read', {note: notes.home}, {universe: work}))
  assert.match(JSON.stringify(read.data), /HOME-NOTE/)
})
