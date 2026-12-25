// Beam and Luma's own browser are gone. A workflow with such a step is kept as it is, does not start, and says which
// step it is. All made up.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {graphWorld, hour, iso} from '../support/graph-world.js'

const step = instructions => ({title: 'Order', instructions, machine: 'mac', provider: 'model'})
const beam = '“Order”: This step used Beam, which Luma no longer has. Change or remove it.'

test('a workflow with a removed step is read whole, does not start and names the step, and its schedule says so', async t => {
  const w = await graphWorld(t)
  const flow = await w.workflow([step('Run @Beam[Weekly order]')], 'Weekly')

  const {row, check} = await w.inApp('workflows.read', {automation: flow})
  assert.equal(row.title, 'Weekly')
  assert.equal(check.refused, beam)

  const started = await w.start('automations.run', {automation: flow, revision: 1, input: []})
  assert.notEqual(started.state, 'running')
  assert.equal(started.problem, 'invalid_input')
  assert.equal(started.data.find(item => item.kind === 'field').value, beam)
  assert.equal(w.view.runsAbout('automation', flow).length, 0)
  assert.equal(w.machines.launches.length, 0)

  const timing = {cadence: 'interval', firstAt: iso(w.clock.now() + hour), timeZone: 'UTC', minutes: 60}
  const template = {action: 'automations.run', input: {automation: flow, revision: 1}}
  await w.keep('schedules.change', {op: 'create', name: 'Run it', timing, template})
  const {items} = await w.inApp('workflows.schedules', {})
  assert.equal(items[0].removed, beam)
})

test('a step of a Luma browser is named as that, and a step that names neither is not refused', async t => {
  const w = await graphWorld(t)
  const old = await w.workflow([step('Use browser.act on the shop page')], 'Shop')
  const read = async id => (await w.inApp('workflows.read', {automation: id})).check
  assert.match((await read(old)).refused, /used a Luma browser, which Luma no longer has/)
  const kept = await w.workflow([step('Open the browser and read the page with web.read')], 'Read')
  assert.equal((await read(kept)).refused, null)
})
