// Paired means full: in the owner's own run that is in full nothing asks, but what takes a device away. Anybody else
// is asked as before.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {asks, bridgeOf} from '../../hub/engine-contract.js'
import {createOwnFull} from '../../hub/engine-levels.js'
import {gateWorld, machine, registry} from '../support/gate.js'

const listed = [{host: machine, provider: 'claude', permissions: ['default', 'bypassPermissions']}]
const command = {machine, text: 'List the folder'}
const steps = [{role: 'button', name: 'Send'}]
const front = {machine, application: 'Notes', goal: 'Send the note', steps}

async function world({mode = 'bypassPermissions', requester} = {}) {
  const ownFull = createOwnFull({catalogue: {routes: () => listed}, proven: () => false})
  const w = await gateWorld({registry, ownFull})
  w.catalogue.allows = () => true
  const seeded = await w.seedRun(requester ? {requester: requester(w)} : {})
  await w.seedLaunch(seeded, {more: {provider: 'claude', mode}})
  const call = (action, input) => ({
    requester: bridgeOf(seeded.requester, seeded.run, 'claude'),
    action,
    input,
    ask: asks.dispatch
  })
  return {
    // A tool call of a program in a chat, and a step of a model of Luma's own, each after text from outside.
    program: (action, input) => w.check(w.bridgeCall(seeded, call(action, input))),
    model: (action, input) => w.check(w.stepCall(seeded, {action, input, review: true, ask: asks.dispatch}))
  }
}

test('in the owner’s own run in full a command and the front app ask nothing, also after outside text', async () => {
  const at = await world()
  for (const [action, input] of [
    ['machines.command', command],
    ['desktop.activate', front]
  ]) {
    assert.equal((await at.program(action, input)).needs, 'none', action)
    assert.equal((await at.model(action, input)).needs, 'none', action)
  }
  assert.equal((await at.program('devices.unpair', {devices: ['phone_1']})).needs, 'press')
})

test('a program that asks, a paired device that is not proven own and a connected program are asked as before', async () => {
  for (const [name, given] of Object.entries({
    asking: {mode: 'default'},
    'not proven own': {requester: w => w.device},
    connection: {requester: w => w.agent}
  })) {
    const answer = await (await world(given)).program('machines.command', command)
    assert.ok(!answer.ok || answer.needs === 'press', name)
  }
})
