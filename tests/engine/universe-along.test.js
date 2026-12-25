import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createWorld, ids, machineList, workflow, stepNode, resultNode, row as row_} from '../support/world.js'
import {projectGraph} from '../../hub/universe-rows.js'
import {universesKind} from '../../hub/products-universes.js'
import {createIndex} from '../../hub/universe-index.js'
import {walk, UNIVERSE_BYTES} from '../../hub/universe-walk.js'
import {sha} from '../../hub/engine-identity.js'
import {startGoal} from '../../hub/goal-runs.js'

const universe = '11111111-1111-4111-8111-111111111111'
const id = n => `2222222${n}-1111-4111-8111-111111111111`
const entry = (n, text, more = {}) => ({
  id: id(n),
  title: 'Title ' + n,
  text,
  themes: [],
  tags: [],
  use: 'reference',
  apply: 'named',
  ...more
})
const entries = [
  entry(1, 'STANDING', {use: 'instruction', apply: 'always', global: true}),
  entry(2, 'RELEVANT', {title: 'kestrel', apply: 'relevant'}),
  entry(3, 'UNRELATED', {title: 'heron', apply: 'relevant'}),
  entry(4, 'ELSEWHERE', {title: 'kestrel', apply: 'relevant', machine: ids.laptop})
]
const {rows} = projectGraph({
  graph: {id: universe, entries},
  version: '1',
  origin: 'local',
  scope: 'luma-local:' + universe,
  account: ids.account,
  workspace: ids.workspace,
  machine: ids.coordinator,
  was: () => null,
  credential: () => false,
  digest: sha
})
const flow = workflow('f1000000-0000-4000-8000-000000000009', [
  stepNode('a', ids.desk, 'claude', {instructions: 'Plan the kestrel.'}),
  resultNode('z')
])
const says = {events: [{type: 'report', text: 'done', outcome: 'reported', files: []}]}

async function open(t, more = {}) {
  const [hub, desk, laptop] = machineList()
  const both = {...desk.providers[0], holds: ['reasoning-only', 'machine-run']}
  const world = await createWorld({
    machines: [{...desk, providers: [both]}, hub, laptop],
    rows: {universes: rows, automations: [flow]},
    kinds: clock => [universesKind({clock})],
    ...more
  })
  t.after(() => world.close())
  world.machines.script(says, says)
  return world
}
const marks = value => ['STANDING', 'RELEVANT', 'UNRELATED', 'ELSEWHERE'].filter(mark => value.includes(mark))
const launched = world => world.machines.launches.at(-1).launch

// Standing instructions in a part of their own, the relevant entry as an input, and nothing else of the Universe.
function goesAlong(world) {
  const {goal, guidance, inputs} = launched(world)
  assert.deepEqual(marks(goal), [])
  assert.deepEqual(marks(guidance), ['STANDING'])
  assert.deepEqual(marks(JSON.stringify(inputs)), ['RELEVANT'])
  // One JSON string of title and text, so that neither leaves its frame.
  assert.deepEqual(JSON.parse(inputs.find(one => one.id === id(2)).text), {title: 'kestrel', text: 'RELEVANT'})
}

test('a whole message takes the standing instructions and the relevant entry to the program', async t => {
  const world = await open(t)
  await world.ask('Where is the kestrel?')
  goesAlong(world)
})

test('a step of a workflow takes them too', async t => {
  const world = await open(t)
  await world.done(world.start('automations.run', {automation: flow.id, revision: 1}))
  goesAlong(world)
})

test('an API chat has the standing instructions, and the relevant entry as data', async t => {
  const world = await open(t, {lines: [{text: 'Here.'}]})
  await world.ask('Where is the kestrel?', {answer_only: true})
  const {parts} = world.models.calls.at(-1)
  const of = mark => parts.filter(part => part.text.includes(mark)).map(part => [part.name, part.trusted])
  assert.deepEqual(of('STANDING'), [['owner-instructions', true]])
  assert.deepEqual(of('RELEVANT'), [['knowledge', false]])
  assert.deepEqual(of('UNRELATED'), [])
})

test('a connected program and a member get nothing of the Universe by themselves', async t => {
  const world = await open(t)
  const run = await world.ask('Where is the kestrel?')
  const owner = world.owner.requester
  const given = requester =>
    world.parts.context.along(world.view, {
      run: run.ids.run,
      step: 0,
      requester,
      machine: ids.desk,
      goal: 'go',
      references: []
    })
  assert.equal(given(owner).entries.length, 1)
  for (const other of [world.agent.requester, {...owner, account: {...owner.account, standing: 'member'}}]) {
    const none = given(other)
    assert.deepEqual([none.guidance, none.entries], [null, []])
  }
})

test('@System is taken from the owner, and its guide goes along', async t => {
  const world = await open(t)
  const run = await world.ask('Help me.', {references: [{kind: 'universe-entry', id: 'system', revision: 1}]})
  assert.equal(run.state, 'done')
  assert.match(launched(world).guidance, /About Luma:/)
})

test('the run of a workflow that a program drafted gets nothing by itself', async t => {
  const drafted = {...flow, draftedBy: {kind: 'connection', id: 'conn_agent', label: 'agent'}}
  const world = await open(t, {rows: {universes: rows, automations: [drafted]}})
  await world.done(world.start('automations.run', {automation: flow.id, revision: 1}))
  assert.equal(world.machines.launches.length, 1)
  assert.deepEqual(marks(JSON.stringify([launched(world).guidance, launched(world).inputs])), [])
})

const row = (name, text, more = {}) => ({
  id: name,
  kind: 'universe-entry',
  revision: 1,
  status: 'known',
  title: name,
  body: {text, apply: 'found', foundOn: null, scope: [], tags: [], themes: [], next: [], ...more}
})

test('the 16,000 bytes go to the named and the standing first, then to the relevant in their order', () => {
  const half = 'x'.repeat(UNIVERSE_BYTES / 2)
  const held = [row('named', half), row('first', 'tea', {next: ['source']}), row('big', half), row('source', 'tea')]
  const found = walk({
    index: createIndex(),
    view: {heads: () => held, row: (_, key) => held.find(one => one.id === key)},
    request: 'first big',
    machine: 'desk',
    references: [{kind: 'universe-entry', id: 'named'}],
    allowed: () => true,
    standingBytes: 100
  })
  assert.deepEqual(
    found.items.map(one => one.row.id),
    ['first', 'source']
  )
  assert.equal(found.cut, true)
})

test('a goal passes its brief and its evidence to its workflow, whose step reads them as the request', async t => {
  const plain = {
    ...flow,
    body: {...flow.body, nodes: [stepNode('a', ids.desk, 'claude'), resultNode('z')], arrows: [{from: 'a', to: 'z'}]}
  }
  const goal = row_('goal', 'goal_1', 'Inbox', {
    classic: null,
    status: 'active',
    attempt: 1,
    brief: 'Find the kestrel',
    evidence: 'It is found',
    references: [],
    budget: {},
    requester: {origin: 'none'},
    automation: {id: flow.id, revision: 1, digest: sha(plain.body)}
  })
  const world = await open(t, {rows: {universes: rows, automations: [plain], goals: [goal]}})
  await world.done(
    startGoal({
      host: {view: world.view, contract: world.parts.contract, workspace: {}},
      channel: world.owner.channel,
      requester: world.owner.requester,
      goal: 'goal_1',
      resume: false
    })
  )
  await world.settle()
  const {goal: asked, inputs} = launched(world)
  assert.match(asked, /brief: Find the kestrel\\nevidence: It is found/)
  assert.deepEqual(marks(JSON.stringify(inputs)), ['RELEVANT'])
})

// Rows of one entry that is kept to one computer.
const keptTo = only => {
  const made = projectGraph({
    graph: {id: universe, entries: [entry(5, 'KEPT', {title: 'kestrel', apply: 'relevant', machine: only})]},
    version: '1',
    origin: 'local',
    scope: 'luma-local:' + universe,
    account: ids.account,
    workspace: ids.workspace,
    machine: ids.coordinator,
    was: () => null,
    credential: () => false,
    digest: sha
  })
  return made.rows
}

test('an entry kept to one computer does not keep a later step of a workflow off another', async t => {
  const two = workflow('f1000000-0000-4000-8000-000000000008', [
    stepNode('a', ids.desk, 'claude', {instructions: 'Plan the kestrel.'}),
    stepNode('b', ids.laptop, 'codex', {instructions: 'Write it.'}),
    resultNode('z')
  ])
  const world = await open(t, {rows: {universes: keptTo(ids.desk), automations: [two]}})
  const run = await world.done(world.start('automations.run', {automation: two.id, revision: 1}))
  assert.equal(run.state, 'reported')
  assert.deepEqual(
    world.machines.launches.map(({launch}) => launch.inputs.filter(one => one.id === id(5)).length),
    [0, 0]
  )
})

test('a hand-over that an entry sent along does not allow is answered with a sentence that names it', async t => {
  const [hub, desk, laptop] = machineList()
  const hand = {name: 'hand_over', input: {machine: ids.desk, provider: 'claude', goal: 'do it'}}
  const world = await createWorld({
    machines: [hub, desk, laptop],
    rows: {universes: keptTo(ids.coordinator)},
    kinds: clock => [universesKind({clock})],
    lines: [{use: [hand]}]
  })
  t.after(() => world.close())
  const run = await world.ask('Look after the kestrel')
  assert.equal(run.state, 'done')
  assert.equal(world.machines.launches.length, 0)
  assert.match(JSON.stringify(run.data), /“kestrel” is kept to Hub, so this was not handed to Desk\./)
})

test('the same sentence where the restriction came with the history of the chat', async t => {
  const [hub, desk, laptop] = machineList()
  const hand = {name: 'hand_over', input: {machine: ids.desk, provider: 'claude', goal: 'do it'}}
  const world = await createWorld({
    machines: [hub, desk, laptop],
    rows: {universes: keptTo(ids.coordinator)},
    kinds: clock => [universesKind({clock})],
    lines: [{text: 'It is there.'}, {use: [hand]}]
  })
  t.after(() => world.close())
  await world.ask('Where is the kestrel?', {chat: ids.chat})
  const run = await world.ask('Now do it there', {chat: ids.chat})
  assert.equal(run.state, 'done')
  assert.equal(world.machines.launches.length, 0)
  assert.match(JSON.stringify(run.data), /“kestrel” is kept to Hub, so this was not handed to Desk\./)
})

test('a standing instruction kept to a computer reaches its step and keeps no later step off another', async t => {
  const two = workflow('f1000000-0000-4000-8000-000000000008', [
    stepNode('a', ids.desk, 'claude'),
    stepNode('b', ids.laptop, 'codex'),
    resultNode('z')
  ])
  const only = projectGraph({
    graph: {
      id: universe,
      entries: [entry(6, 'DESKONLY', {use: 'instruction', apply: 'always', global: true, machine: ids.desk})]
    },
    version: '1',
    origin: 'local',
    scope: 'luma-local:' + universe,
    account: ids.account,
    workspace: ids.workspace,
    machine: ids.coordinator,
    was: () => null,
    credential: () => false,
    digest: sha
  }).rows
  const world = await open(t, {rows: {universes: only, automations: [two]}})
  const run = await world.done(world.start('automations.run', {automation: two.id, revision: 1}))
  assert.equal(run.state, 'reported')
  assert.deepEqual(
    world.machines.launches.map(({launch}) => !!launch.guidance?.includes('DESKONLY')),
    [true, false]
  )
})

test('each run keeps what it went through, as IDs without titles', async t => {
  const world = await open(t, {lines: [{text: 'Here.'}]})
  for (const more of [{answer_only: true}, {}]) {
    const run = await world.ask('Where is the kestrel?', more)
    const walk = world.view.run(run.ids.run).walk
    assert.deepEqual(
      walk.find(one => one.id === id(2)),
      {kind: 'universe-entry', id: id(2), revision: 1, how: 'match'}
    )
  }
})

const work = '33333333-1111-4111-8111-111111111111'
const workRows = only =>
  projectGraph({
    graph: {id: universe, entries: [], universes: [{id: work, name: 'Work', entries: []}]},
    version: '1',
    origin: 'local',
    scope: 'luma-local:' + universe,
    account: ids.account,
    workspace: ids.workspace,
    machine: ids.coordinator,
    was: () => null,
    credential: () => false,
    digest: sha
  }).rows.map(row => (row.id === work && only ? {...row, restrictedTo: only} : row))

test('a Universe that leaves the coordinator out still shows its own things to the owner and its runs', async t => {
  const world = await open(t, {
    rows: {universes: workRows([ids.desk]), automations: [{...flow, universe: work}]},
    lines: [{text: 'ANSWER-ONE'}, {text: 'ANSWER-TWO'}]
  })
  const item = world.view.row('automations', flow.id)
  assert.equal(world.parts.isolation.mayRead(world.view, world.owner.requester, item, [ids.coordinator]), true)
  const more = {universe: work}
  const first = await world.done(world.start('luma.ask', {text: 'WORD-ONE', answer_only: true}, more))
  await world.done(world.start('luma.ask', {text: 'WORD-TWO', chat: first.ids.chat, answer_only: true}, more))
  assert.match(JSON.stringify(world.models.calls.at(-1).parts), /WORD-ONE/)
})

test('a message sent again after its Universe was deleted gets the answer that exists', async t => {
  const world = await open(t, {rows: {universes: workRows(null)}, lines: [{text: 'Here.'}]})
  const send = key => world.done(world.start('luma.ask', {text: 'Hello', answer_only: true}, {universe: work, key}))
  const first = await send('key-of-one-message')
  const gone = world.view.row('universes', work)
  await world.parts.journal.transact(
    () => ({entries: [], changes: [{table: 'universes', id: gone.id, value: null}], value: null}),
    {lane: 'owner'}
  )
  assert.equal((await send('key-of-one-message')).ids.run, first.ids.run)
  assert.equal((await send('key-of-another')).problem, 'invalid_input')
})
