// Contract 3C: the shipped input of one tab task, without sessions, over the shipped tabs and a browser in memory.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createInput} from '../../hub/engine-input.js'
import {clock as scripted} from '../support/clock.js'
import {fakeTabs, owner, portal, shop, workspace} from '../support/tab.js'

const click = name => ({op: 'click', role: 'button', name})
const tick = () => new Promise(done => setImmediate(done))

async function world() {
  const clock = scripted({at: 1000})
  const browser = fakeTabs()
  const opened = await browser.open()
  const {page} = opened
  for (const name of ['One', 'Two']) page.state.controls.add(name)
  const input = createInput({tabs: browser.tabs, surfaces: browser.surfaces, clock})
  const command = (steps = [click('One'), click('Two')], more = {}) => ({
    action: 'browser.act',
    version: 2,
    operation: 'op_1',
    run: 'run_1',
    step: 0,
    workspace,
    requester: {...owner},
    actor: {...owner, id: 'task_1'},
    target: {kind: 'tab', id: opened.tab, revision: browser.tabs.show(opened.tab).revision},
    input: {machine: 'machine_1', tab: opened.tab, address: shop, goal: 'Buy', steps},
    deadline: 600_000,
    ...more
  })
  const said = {no: null}
  const may = () => (said.no ? {ok: false, state: 'stopped', code: said.no} : {ok: true})
  const run = steps => input.perform(command(steps), {may})
  return {clock, browser, tab: opened.tab, page, log: page.state.log, input, command, said, may, run}
}

test('A finished tab task says how many inputs were sent, on which tab and at which generation', async () => {
  const w = await world()
  const answer = await w.run()
  assert.equal(answer.outcome, 'done')
  assert.equal(answer.proof, 'dispatched')
  assert.equal(answer.revision, w.browser.tabs.show(w.tab).revision)
  assert.deepEqual(answer.evidence, {
    kind: 'observation',
    ref: `${w.tab}#2`,
    sha: 'sha256:' + createHash('sha256').update(shop).digest('hex')
  })
  assert.deepEqual(answer.data, [])
})

test('After a no between two steps nothing more reaches the page', async () => {
  const w = await world()
  w.page.state.onInput = () => (w.said.no = 'stopped')
  const answer = await w.run()
  assert.equal(answer.outcome, 'stopped')
  assert.deepEqual(w.log, ['click One'])
  assert.deepEqual(w.page.state.sent, ['mouseMoved', 'mousePressed', 'mouseReleased'])
})

test('The three messages of a click are sent together, before any answer is waited for', async () => {
  const w = await world()
  w.page.state.silent = true
  const done = w.run([click('One')])
  const thrown = assert.rejects(done)
  await w.clock.advance(0)
  await tick()
  assert.deepEqual(w.page.state.sent, ['mouseMoved', 'mousePressed', 'mouseReleased'])
  await w.clock.advance(5000)
  await thrown
})

test('A control that is disabled is waited for and pressed once it is enabled', async () => {
  const w = await world()
  w.page.state.disabled.add('One')
  const done = w.run([click('One')])
  await w.clock.advance(2000)
  assert.deepEqual(w.log, [])
  w.page.state.disabled.delete('One')
  await w.clock.advance(100)
  assert.equal((await done).outcome, 'done')
  assert.deepEqual(w.log, ['click One'])
})

test('A control that does not come within the step time ends the task as failed', async () => {
  const w = await world()
  let answer
  const done = w.run([click('Three')]).then(got => (answer = got))
  await w.clock.advance(4999)
  assert.equal(answer, undefined)
  await w.clock.advance(101)
  await done
  assert.equal(answer.outcome, 'failed')
  assert.deepEqual(w.log, [])
})

test('A control that is there twice is not pressed', async () => {
  const w = await world()
  w.page.state.twice.add('One')
  const done = w.run()
  await w.clock.advance(6000)
  assert.equal((await done).outcome, 'failed')
  assert.deepEqual(w.page.state.sent, [])
})

test('Without a session a click that navigates ends the task before its next step', async () => {
  const w = await world()
  w.page.state.onInput = () => w.page.navigate('https://shop.example.com/step-2')
  const answer = await w.run()
  assert.equal(answer.outcome, 'stopped')
  assert.equal(answer.proof, 'dispatched')
  assert.deepEqual(w.log, ['click One'])
})

test('A tab that moves to a refused address ends the task as failed', async () => {
  const w = await world()
  w.page.state.onInput = () => w.page.navigate(portal + '/')
  const answer = await w.run()
  assert.equal(answer.outcome, 'failed')
  assert.deepEqual(w.log, ['click One'])
})

test('A tab that closes while its task looks for a control ends the task as stopped', async () => {
  const w = await world()
  const done = w.run([click('Three')])
  await w.clock.advance(1000)
  w.page.emit('close')
  await w.clock.advance(100)
  const answer = await done
  assert.equal(answer.outcome, 'stopped')
  assert.equal(answer.evidence, null)
  assert.deepEqual(w.log, [])
})

test('A second task on a tab in use is refused with stale_revision', async () => {
  const w = await world()
  const first = w.run([click('Three')])
  await w.clock.advance(100)
  // It names the present generation, so only the holder differs.
  const second = w.command([click('One')], {operation: 'op_2'})
  assert.equal(w.input.ready(second), 'stale_revision')
  assert.equal((await w.input.perform(second, {may: w.may})).outcome, 'failed')
  assert.deepEqual(w.log, [])
  w.said.no = 'stopped'
  await w.clock.advance(100)
  await first
})

test('A tab task of another kind or for a refused address is refused with unsupported', async () => {
  const w = await world()
  assert.equal(w.input.ready(w.command()), null)
  assert.equal(w.input.ready(w.command(undefined, {action: 'beam.act'})), 'unsupported')
  assert.equal(w.input.ready(w.command(undefined, {version: 1})), 'unsupported')
  const elsewhere = w.command()
  elsewhere.input.address = portal + '/'
  assert.equal(w.input.ready(elsewhere), 'unsupported')
})

test('A tab task with text for a click or none for typing is refused with invalid_input', async () => {
  const w = await world()
  const ready = step => w.input.ready(w.command([step]))
  assert.equal(ready({...click('One'), text: 'x'}), 'invalid_input')
  assert.equal(ready({op: 'type', role: 'textbox', name: 'One'}), 'invalid_input')
  assert.equal(ready({op: 'type', role: 'textbox', name: 'One', text: 'x'}), null)
})

test('A tab of another workspace or account is refused with not_found', async () => {
  const w = await world()
  assert.equal(w.input.ready(w.command(undefined, {workspace: 'ws_2'})), 'not_found')
  assert.equal(w.input.ready(w.command(undefined, {requester: {...owner, account: 'account_2'}})), 'not_found')
})

test('A tab that no longer shows the address of the card is refused with stale_revision', async () => {
  const w = await world()
  // The generation is the present one, so only the address differs.
  w.page.navigate('https://shop.example.com/other')
  assert.equal(w.input.ready(w.command()), 'stale_revision')
})

test('An input that the browser does not confirm in time is unknown and not sent again', async () => {
  const w = await world()
  w.page.state.silent = true
  // perform throws, which the executor answers as unknown_outcome.
  const thrown = assert.rejects(w.run(), /no_answer/)
  await w.clock.advance(5000)
  await thrown
  await w.clock.advance(10_000)
  assert.deepEqual(w.page.state.sent, ['mouseMoved', 'mousePressed', 'mouseReleased'])
})

test('A tab task that sent nothing has no proof', async () => {
  const w = await world()
  w.said.no = 'stopped'
  const answer = await w.run()
  assert.equal(answer.outcome, 'stopped')
  assert.equal(answer.proof, null)
  assert.deepEqual(w.page.state.sent, [])
})
