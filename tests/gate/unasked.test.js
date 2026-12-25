// Luma's own cards follow the mode that the person chose for the program in the chat, and no model widens its own.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {asks, bridgeOf} from '../../hub/engine-contract.js'
import {account, gateWorld, machine, other, registry, route} from '../support/gate.js'

const app = {machine, action: 'launch', app: 'Notes'}
const full = {provider: 'claude', mode: 'bypassPermissions'}

async function world({launch = full, on = machine, requester, restrictedTo, away} = {}) {
  const w = await gateWorld({registry})
  w.catalogue.allows = () => true
  if (away) w.catalogue.machine = id => ({account: id === away ? 'someone_else' : account})
  const seeded = await w.seedRun(requester ? {requester: requester(w)} : {})
  if (restrictedTo) await w.seedCall(seeded, {restrictedTo})
  await w.seedLaunch(seeded, {on, more: launch})
  // Full access that the person pressed for.
  for (const [provider, mode] of [
    ['claude', 'bypassPermissions'],
    ['codex', 'danger-full-access']
  ])
    await w.set(`providers.program.${on}.${provider}`, {
      model: null,
      effort: null,
      modes: {default: mode},
      confirmed: true
    })
  // A tool call of the program of that launch.
  const calls = (action, input) =>
    w.bridgeCall(seeded, {
      requester: bridgeOf(seeded.requester, seeded.run, launch.provider),
      action,
      input,
      ask: asks.dispatch
    })
  return {w, seeded, calls}
}
test('a program in full or automatic opens an app with no card, at the call and at the effect', async () => {
  for (const launch of [full, {provider: 'claude', mode: 'auto'}, {provider: 'codex', mode: 'danger-full-access'}]) {
    const {w, calls} = await world({launch})
    const call = calls('devices.run.launch', app)
    const answer = await w.admit(call)
    assert.deepEqual([answer.ok, answer.needs, answer.raise, answer.admission.unasked], [true, 'none', null, true])
    const effect = await w.check({
      ...call,
      point: 'effect',
      channel: null,
      operation: answer.operation,
      origin: null,
      admission: null
    })
    assert.deepEqual([effect.ok, effect.needsApprover], [true, false], effect.code)
  }
})

test('the card stays for another mode, a connection, another computer of another account, and a restricted result', async () => {
  const cases = {
    'no mode': {launch: {provider: 'claude', mode: 'default'}},
    'accept edits': {launch: {provider: 'claude', mode: 'acceptEdits'}},
    connection: {requester: w => w.agent},
    'another account': {on: other, away: other},
    restricted: {restrictedTo: [other]}
  }
  for (const [name, given] of Object.entries(cases)) {
    const {w, calls} = await world(given)
    const answer = await w.check(calls('devices.run.launch', app))
    assert.ok(!answer.ok || answer.needs === 'press', name)
  }
})

test('the riskier actions run without a card in full and keep it in automatic', async () => {
  const input = {machine, action: 'shortcut', name: 'Send report'}
  for (const [mode, needs] of [
    ['bypassPermissions', 'none'],
    ['auto', 'press']
  ]) {
    const {w, calls} = await world({launch: {provider: 'claude', mode}})
    assert.equal((await w.check(calls('devices.run.shortcut', input))).needs, needs, mode)
  }
})

test('a model that names a wider mode than the person chose gets a card with that mode', async () => {
  const {w, seeded, calls} = await world()
  w.routes = [
    route({provider: 'claude', type: 'cli', holds: ['machine-run'], permissions: ['auto', 'bypassPermissions']})
  ]
  await w.set(`providers.program.${machine}.claude`, {model: null, effort: null, modes: {default: 'auto'}})
  const task = mode => calls('tasks.run', {machine, provider: 'claude', goal: 'List the folder', mode})
  const wider = await w.check(task('bypassPermissions'))
  assert.deepEqual([wider.needs, wider.raise?.card.mode], ['press', 'bypassPermissions'], wider.code)
  assert.equal((await w.check(task('auto'))).needs, 'none')

  const drawn = permission =>
    JSON.stringify({
      nodes: [
        {id: 'a', kind: 'human', x: 0, y: 0, text: ''},
        {id: 'b', kind: 'luma', x: 0, y: 1, text: ''},
        {id: 'c', kind: 'phase', x: 0, y: 2, text: 'Tidy', choice: {id: 'claude', permission}},
        {id: 'd', kind: 'result', x: 0, y: 3, text: ''}
      ],
      edges: ['ab', 'bc', 'cd'].map(id => ({id, from: id[0], to: id[1], label: ''}))
    })
  const save = permission =>
    w.stepCall(seeded, {
      action: 'workflows.save',
      input: {name: 'Tidy', drawn: drawn(permission)},
      origin: ['step', seeded.run, 1, 'call_1', 0]
    })
  assert.equal((await w.check(save('bypassPermissions'))).needs, 'press')
  assert.equal((await w.check(save('plan'))).needs, 'none')
})

test('an action that no program is offered keeps its card in full', async () => {
  const {w, calls} = await world()
  assert.equal((await w.check(calls('machines.command', {machine, text: 'run the report'}))).needs, 'press')
})

test('a run that works from drafted words keeps its card', async () => {
  const {w, calls} = await world()
  const call = calls('devices.run.launch', app)
  const answer = await w.journal.transact(view => ({
    value: w.gate.check(
      {
        ...view,
        run: id => ({...view.run(id), draftedBy: {kind: 'connection', id: 'conn_1', label: 'none'}})
      },
      call
    )
  }))
  assert.equal(answer.needs, 'press', answer.code)
})

test('a full access that nobody pressed for leaves every card where it is', async () => {
  const {w, calls} = await world()
  await w.set(`providers.program.${machine}.claude`, {model: null, effort: null, modes: {default: full.mode}})
  await w.set('route.chat.chat_1', {machine, provider: 'claude', model: null, effort: null, mode: full.mode})
  assert.equal((await w.check(calls('devices.run.launch', app))).needs, 'press')
})

const flowDrawn = (permission, text) =>
  JSON.stringify({
    nodes: [
      {id: 'a', kind: 'human', x: 0, y: 0, text: ''},
      {id: 'b', kind: 'luma', x: 0, y: 1, text: ''},
      {id: 'c', kind: 'phase', x: 0, y: 2, text, choice: {id: 'claude', ...(permission && {permission})}},
      {id: 'd', kind: 'result', x: 0, y: 3, text: ''}
    ],
    edges: ['ab', 'bc', 'cd'].map(id => ({id, from: id[0], to: id[1], label: ''}))
  })
async function saving(saved, mine) {
  const {w, seeded} = await world()
  await w.set(`providers.program.${machine}.claude`, {model: null, effort: null, modes: {default: mine}})
  await w.put('automation', 'auto_1', {body: {drawn: JSON.parse(flowDrawn(saved, 'Tidy'))}})
  return input =>
    w.check(
      w.stepCall(seeded, {
        action: 'workflows.save',
        input: {automation: 'auto_1', ...input},
        origin: ['step', seeded.run, 1, 'call_1', 0]
      })
    )
}

test('a model that changes the words of a step in full gets a card with that mode', async () => {
  const save = await saving(full.mode, 'plan')
  for (const input of [{drawn: flowDrawn(full.mode, 'Something else')}, {prompt: 'Something else'}]) {
    const answer = await save(input)
    assert.deepEqual([answer.needs, answer.raise?.card.mode], ['press', full.mode], answer.code)
  }
  assert.equal((await save({drawn: flowDrawn(full.mode, 'Tidy')})).needs, 'none')
})

test("'default' is mild only where the person's mode or the saved step's is none or 'default'", async () => {
  const save = await saving('plan', 'plan')
  for (const permission of ['default', '']) {
    assert.equal((await save({drawn: flowDrawn(permission, 'Tidy')})).needs, 'press', permission)
  }
  const {w, calls} = await world()
  w.routes = [route({provider: 'claude', type: 'cli', holds: ['machine-run'], permissions: ['default', 'plan']})]
  const task = () => calls('tasks.run', {machine, provider: 'claude', goal: 'List the folder', mode: 'default'})
  await w.set(`providers.program.${machine}.claude`, {model: null, effort: null, modes: {default: 'plan'}})
  assert.equal((await w.check(task())).needs, 'press')
  await w.set(`providers.program.${machine}.claude`, {model: null, effort: null, modes: {}})
  assert.equal((await w.check(task())).needs, 'none')
})
