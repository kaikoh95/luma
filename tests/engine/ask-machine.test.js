// Contract O, AN ASK THAT NAMES 'mac': the word is the coordinator for the gate, the route and step.opened, and the
// stored input keeps it. Over the small world, on the owner's channel and on a schedule's.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {Temporal} from '@js-temporal/polyfill'
import {createWorkspace} from '../../hub/workspace.js'
import {createWorld, ids} from '../support/world.js'

const hour = 3600000
const input = {text: 'Water the plants', references: [], machine: 'mac'}

test('a luma.ask whose input names the machine mac runs on the coordinator, and its stored input keeps the word', async t => {
  const w = await createWorld({lines: Array.from({length: 4}, () => ({text: 'Watered.'}))})
  t.after(() => w.close())
  const storedInput = operation => JSON.parse(w.view.text(w.view.operation(operation).input).text)
  const opened = run => w.entries('step.opened').filter(entry => entry.run === run)

  // The owner's channel.
  const asked = await w.start('luma.ask', input)
  assert.equal(asked.state, 'done', asked.problem)
  assert.deepEqual(storedInput(asked.ids.operation), input)
  assert.deepEqual(
    opened(asked.ids.run).map(entry => entry.machine),
    [ids.coordinator]
  )
  // A machine that is really unknown is refused as before.
  const nowhere = await w.start('luma.ask', {...input, machine: 'nowhere'})
  assert.deepEqual([nowhere.state, nowhere.problem], ['denied', 'not_found'])

  // A schedule's channel: its template names no machine of its own, so it holds the word.
  const workspace = createWorkspace({
    journal: w.parts.journal,
    clock: w.clock,
    newId: w.newId,
    workspace: ids.workspace,
    account: ids.account,
    keys: null
  })
  const offered = w.parts.registry.actions.filter(row => row.exposure.models !== 'none').map(row => row.id)
  let made = 0
  const keep = async (action, change, base = null) => {
    const command = {
      operation: 'op_test_' + ++made,
      requester: w.owner.requester,
      account: ids.account,
      action,
      input: change,
      base,
      at: w.clock.now(),
      offered
    }
    const answer = await workspace.keep({account: ids.account, self: 'mac', command})
    assert.equal(answer.ok, true, answer.code)
    return answer
  }
  const firstAt = Temporal.Instant.fromEpochMilliseconds(w.clock.now() + hour).toString({
    smallestUnit: 'millisecond'
  })
  const timing = {cadence: 'interval', firstAt, timeZone: 'UTC', minutes: 60}
  const template = {action: 'luma.ask', input}
  const {id} = await keep('schedules.change', {op: 'create', name: 'Plants', timing, template})
  await keep('workflows.activate', {schedule: id, on: true}, w.view.row('schedules', id).revision)
  const channel = {
    via: 'schedule',
    handle: id,
    account: {id: ids.account, standing: 'owner'},
    constellation: ids.constellation,
    workspace: ids.workspace,
    machine: ids.coordinator,
    deviceClass: 'hub',
    shares: 0,
    label: null,
    capability: null,
    peer: null,
    insideRun: null,
    proof: null
  }
  const stamped = w.parts.stamp(channel)
  assert.equal(stamped.ok, true, stamped.code)
  const call = {action: 'luma.ask', input, key: 'occ_' + 'a'.repeat(40), about: {kind: 'schedule', id}, wait: 0}
  const started = await w.done(
    w.parts.contract.start({
      channel,
      requester: stamped.requester,
      input: {...call, review: false, tell: 'chat'},
      signal: new AbortController().signal
    })
  )
  assert.equal(started.problem, null)
  await w.settle()
  assert.deepEqual(storedInput(started.ids.operation), input)
  assert.deepEqual(
    opened(started.ids.run).map(entry => entry.machine),
    [ids.coordinator]
  )
  assert.equal(w.view.run(started.ids.run).state, 'done')
})
