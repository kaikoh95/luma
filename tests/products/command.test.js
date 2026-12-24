// Contract 6.8, A WHOLE COMMAND TO A MACHINE: the words go to Luma's own model once, and one typed action that the
// planner's rules take is admitted as a step. The ports are doubles: the helper call, the rules and the step.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {openRows} from '../../hub/action-registry.js'
import {commandStep} from '../../hub/products-today.js'
import {owner, registry} from '../support/gate.js'

const MACHINE = 'machine-1'
const WORDS = 'set a timer for five minutes'
const input = {machine: MACHINE, text: WORDS}

function world(answer, {allowed = true} = {}) {
  const seen = {helper: [], allows: [], steps: []}
  const command = commandStep({
    helper: async call => {
      seen.helper.push(call)
      return typeof answer === 'string' ? {ok: true, value: answer, usage: {}} : answer
    },
    allows: asked => {
      seen.allows.push(asked)
      return allowed
    }
  })
  const step = async use => {
    seen.steps.push(use)
    return {state: 'waiting'}
  }
  return {seen, run: (requester = owner) => command({input, requester}, step)}
}
const actions = (...list) => JSON.stringify({actions: list})

test('one fitting action is admitted with its own review and card, and the words never reach a machine', async () => {
  const {seen, run} = world(actions({action: 'timer', seconds: 300, text: null}))
  assert.deepEqual(await run(), {state: 'waiting'})
  // One call of the model for the account that asked, with the words as data.
  assert.equal(seen.helper.length, 1)
  assert.deepEqual(
    [seen.helper[0].purpose, seen.helper[0].account, seen.helper[0].input.user],
    ['command', owner.account.id, WORDS]
  )
  // The step is the typed action alone: its row has its own review, and nothing of the words is in it.
  const typed = {machine: MACHINE, action: 'timer', seconds: 300}
  assert.deepEqual(seen.steps, [{action: 'devices.run.timer', input: typed}])
  assert.deepEqual(seen.allows, [{machine: MACHINE, action: 'devices.run.timer', input: typed}])
  assert.ok(!JSON.stringify(seen.steps).includes(WORDS))
  const row = registry.action('devices.run.timer')
  assert.equal(registry.validate(row, typed).ok, true)
  assert.equal(row.review.owner, 'today')
})

test('no fitting action, or two, is refused with a sentence and nothing runs', async () => {
  const refused = {ok: false, code: 'invalid_input', at: 'text'}
  const cases = [
    world(actions()),
    world(actions({action: 'timer', seconds: 60}, {action: 'volume', level: 10})),
    world(actions({action: 'shell', text: 'rm'})),
    world('not JSON'),
    // One that the planner's rules do not take for this machine.
    world(actions({action: 'launch', app: 'Nothing'}), {allowed: false})
  ]
  for (const {seen, run} of cases) {
    assert.deepEqual(await run(), refused)
    assert.deepEqual(seen.steps, [])
  }
  // A model call that fails tells why, and nothing runs.
  const offline = world({ok: false, code: 'coordinator_offline'})
  assert.deepEqual(await offline.run(), {ok: false, code: 'coordinator_offline'})
  assert.deepEqual(offline.seen.steps, [])
})

test('a connected agent, a schedule, a member and a run of a connection never see the row', async () => {
  const origin = {connection: 'conn_1', grant: 1}
  const others = [
    {...owner, kind: 'connection', origin},
    {...owner, kind: 'run', origin},
    {...owner, kind: 'schedule'},
    {...owner, account: {...owner.account, standing: 'member'}}
  ]
  const everything = everythingOf()
  const offered = requester => registry.summaryFor(everything, requester).some(item => item.id === 'machines.command')
  assert.equal(offered(owner), true)
  for (const requester of others) {
    // The registry offers an owner-turns row to a schedule of the owner: there the handler alone refuses.
    if (requester.kind !== 'schedule') {
      assert.equal(offered(requester), false, requester.kind)
      assert.equal(registry.schemaFor('machines.command', everything, requester), null)
    }
    // And a call that came through all the same asks no model and runs nothing.
    const {seen, run} = world(actions({action: 'timer', seconds: 60}))
    assert.deepEqual(await run(requester), {ok: false, code: 'unsupported'})
    assert.deepEqual([seen.helper, seen.steps], [[], []])
  }
})

test('openRows is empty, and the tools of a connected agent stay the 36', () => {
  assert.deepEqual(openRows(registry.actions), [])
  assert.equal(registry.toolsFor(everythingOf(), 'local').length, 36)
  const row = registry.action('machines.command')
  assert.deepEqual(
    [row.version, row.effect, row.target, row.freeText, row.exposure.agent, row.exposure.models],
    [3, 'execute', 'machine', ['text'], 'not-in-v1', 'owner-turns']
  )
  assert.equal(registry.validate(row, {machine: MACHINE, text: 'x'.repeat(500)}).ok, true)
  assert.equal(registry.validate(row, {machine: MACHINE, text: 'x'.repeat(501)}).ok, false)
})

function everythingOf() {
  return {
    actions: new Set(registry.actions.map(row => row.id)),
    scopes: new Set(registry.actions.map(row => row.scope))
  }
}
