// A message to the owner's own AI program goes to it whole: a run on the computer, and no model call.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createHistory} from '../../hub/chat-history.js'
import {createAsked} from '../../hub/connector-asked.js'
import {createRoutes} from '../../hub/engine-routes.js'
import {createTurns} from '../../hub/engine-turns.js'
import {machine, route} from '../support/gate.js'
import {createWorld, ids, machineList} from '../support/world.js'

// Claude Code on the desk, first in the catalogue, for a call and for a run.
async function open(t, options) {
  const [hub, desk, laptop] = machineList()
  const permissions = ['default', 'plan', 'bypassPermissions']
  const claude = {...desk.providers[0], holds: ['reasoning-only', 'machine-run'], permissions}
  const w = await createWorld({machines: [{...desk, providers: [claude]}, hub, laptop], ...options})
  t.after(() => w.close())
  return w
}
const says = text => ({
  events: [
    {type: 'delta', text},
    {type: 'report', text, outcome: 'reported', files: []}
  ]
})

test("The owner's message makes one run and no model call, and the program's words are the reply", async t => {
  const w = await open(t)
  w.machines.script(says('Hello.'), says('Done.'))
  const first = await w.ask('hi', {chat: ids.chat})
  assert.equal(first.state, 'done')
  await w.ask('write it down', {chat: ids.chat})

  assert.equal(w.models.calls.length, 0)
  assert.equal(w.machines.launches.length, 2)
  const [one, two] = w.machines.launches.map(started => started.launch)
  assert.equal(one.goal, 'hi')
  assert.equal(one.continuity, null)
  assert.match(two.continuity, /Hello\./)

  const history = createHistory({machine: ids.coordinator})
  const {turns} = history.page(w.view, w.owner.requester, {chat: ids.chat})
  assert.deepEqual(
    turns.map(turn => [turn.state, turn.answer.text, turn.steps.length]),
    [
      ['done', 'Hello.', 1],
      ['done', 'Done.', 1]
    ]
  )
})

test("A connected program's message never starts a run this way", async t => {
  const w = await open(t, {lines: [{text: 'Read only.'}]})
  const asked = await w.ask('hi', {by: w.agent, wait: 0})
  await w.done(w.answer(asked))
  await w.settle()
  assert.equal(w.machines.launches.length, 0)
  assert.equal(w.models.calls.length, 1)
})

test('A message with Answer only stays thinking-only', async t => {
  const w = await open(t, {lines: [{text: 'Just words.'}]})
  const got = await w.ask('hi', {answer_only: true})
  assert.equal(got.state, 'done')
  assert.equal(w.models.calls.length, 1)
  assert.equal(w.machines.launches.length, 0)
})

test("An allowed program's message and task both run to their end, with the AI program's question in its window", async t => {
  const w = await open(t)
  const record = {...w.view.connection('conn_agent'), access: 'all'}
  const hub = {
    kind: 'coordinator',
    id: ids.coordinator,
    account: ids.account,
    machine: ids.coordinator,
    grant: 'none',
    origin: 'none'
  }
  const head = {epoch: 1, workspace: ids.workspace, account: ids.account, run: null, step: null, operation: null}
  await w.parts.journal.transact(
    () => ({
      entries: [{...head, requester: hub, type: 'connection', record}],
      changes: []
    }),
    {flush: true, lane: 'owner'}
  )
  const prompt = {type: 'prompt', prompt: 'p1', text: 'May I?', choices: [], expiresIn: 60_000}
  w.machines.script({events: [prompt, ...says('Asked.').events]}, says('Done.'))

  const waiting = await w.ask('hi', {by: w.agent})
  assert.equal(waiting.state, 'waiting', waiting.problem?.code)
  const asked = createAsked({contract: w.parts.contract, view: w.view, clock: w.clock})
  assert.ok(await asked.question(w.agent, waiting))
  await w.done(w.answer(waiting))
  await w.settle()
  assert.equal(w.view.run(waiting.ids.run).state, 'done')

  const task = {goal: 'List the folder', machine: ids.desk, provider: 'claude'}
  const ran = await w.done(w.start('tasks.run', task, {by: w.agent}))
  assert.equal(ran.state, 'reported', ran.problem?.code)
  assert.equal(w.machines.launches.length, 2)
})

test('full as the default of the program holds in a chat with its own model, in a hand-over and for no connection', async t => {
  const hand = {name: 'hand_over', input: {machine: ids.desk, provider: 'claude', goal: 'Run the checks.'}}
  const w = await open(t, {lines: [{use: [hand]}]})
  w.machines.script(says('One.'), says('Two.'), says('Three.'))
  const hubRequester = {
    kind: 'coordinator',
    id: ids.coordinator,
    account: ids.account,
    machine: ids.coordinator,
    grant: 'none',
    origin: 'none'
  }
  const head = {epoch: 1, workspace: ids.workspace, account: ids.account, run: null, step: null, operation: null}
  const set = (name, value) => ({...head, requester: hubRequester, type: 'setting', name, value})
  await w.parts.journal.transact(
    () => ({
      entries: [
        set('providers.program.' + ids.desk + '.claude', {
          model: null,
          effort: null,
          modes: {default: 'bypassPermissions'},
          confirmed: true
        }),
        // The chat's own choice of a model, with no mode.
        set('route.chat.' + ids.chat, {machine: ids.desk, provider: 'claude', model: null, effort: null, mode: null})
      ],
      changes: []
    }),
    {flush: true, lane: 'owner'}
  )

  await w.ask('hi', {chat: ids.chat})
  // The chat then takes a model of Luma's, which hands its task over.
  const luma = {machine: ids.coordinator, provider: 'model', model: null, effort: null, mode: null}
  await w.parts.journal.transact(() => ({entries: [set('route.chat.' + ids.chat, luma)], changes: []}), {
    flush: true,
    lane: 'owner'
  })
  await w.ask('check it', {chat: ids.chat})
  assert.equal(w.models.calls.length, 1)
  const modes = w.machines.launches.map(started => started.launch.mode)
  assert.deepEqual(modes, ['bypassPermissions', 'bypassPermissions'])

  const task = {goal: 'List the folder', machine: ids.desk, provider: 'claude'}
  const record = {...w.view.connection('conn_agent'), access: 'all'}
  await w.parts.journal.transact(
    () => ({entries: [{...head, requester: hubRequester, type: 'connection', record}], changes: []}),
    {flush: true, lane: 'owner'}
  )
  await w.done(w.start('tasks.run', task, {by: w.agent}))
  assert.equal(w.machines.launches.at(-1).launch.mode, 'default')
})

test('a scheduled ask takes the Schedules mode and no pin of a chat', () => {
  const claude = route({provider: 'claude', type: 'cli', permissions: ['default', 'plan', 'bypassPermissions']})
  const turns = createTurns({
    context: {},
    routes: createRoutes(),
    limits: {},
    models: {},
    catalogue: {routes: () => [claude]},
    newId: prefix => prefix + '1',
    clock: {now: () => 1}
  })
  const pin = {machine, provider: 'claude', model: null, effort: null, mode: null}
  const settings = {
    'route.role.reasoning-only': pin,
    ['providers.program.' + machine + '.claude']: {
      model: null,
      effort: null,
      modes: {default: 'bypassPermissions', schedules: 'plan'},
      confirmed: true
    }
  }
  const view = {setting: name => settings[name] ?? null, run: () => null, row: () => null}
  const requester = {kind: 'schedule', account: {standing: 'owner'}, grant: 'none', origin: 'none'}
  const asked = {run: 'run_1', requester, rights: {providers: 'all'}, input: {text: 'x'}, chat: null, pinned: null}
  assert.equal(turns.first(view, asked).whole?.mode, 'plan')
})
