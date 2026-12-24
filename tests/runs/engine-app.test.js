// Contract 3D: the shipped app task over a scripted adapter and the shipped surfaces.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createAppTask} from '../../hub/engine-app.js'
import {createSurfaces} from '../../hub/engine-surfaces.js'

const surfaces = createSurfaces({portal: 'https://luma.example.com'})
const save = {role: 'button', label: 'Save', signature: 'sig_save'}
const close = {role: 'button', label: 'Close', signature: 'sig_close'}
const steps = [
  {role: 'button', name: 'Save'},
  {role: 'button', name: 'Close'}
]

// The adapter of hub/assist.js in memory. window is what an inspect shows, and may answers by the count of its calls.
function world({noFrom = Infinity, onInspect, press = () => ({ok: true})} = {}) {
  const calls = []
  const window = {ok: true, application: 'Notepad', bundle: null, scope: 'window_1', controls: [save, close]}
  let inspects = 0,
    asked = 0
  const adapter = async (command, args) => {
    assert.deepEqual(args, ['--assist'])
    if (command.op === 'inspect') {
      calls.push('inspect')
      onInspect?.(++inspects, window)
      return structuredClone(window)
    }
    calls.push(`activate ${command.signature} ${command.scope}`)
    return press(command)
  }
  const task = createAppTask({adapter, surfaces})
  const may = () => {
    calls.push('may')
    return ++asked >= noFrom ? {ok: false, code: 'stopped'} : {ok: true}
  }
  const command = (input = {}, action = 'desktop.activate') => ({
    action,
    input: {machine: 'machine_1', application: 'Notepad', goal: 'Save it', steps, ...input}
  })
  const run = () => task.perform(command(), {may})
  const presses = () => calls.filter(call => call.startsWith('activate'))
  return {task, window, calls, command, run, presses}
}

test('Each step in an app is looked at, asked for and pressed, and the window is checked at the end', async () => {
  const w = world()
  const answer = await w.run()
  assert.equal(answer.outcome, 'done')
  assert.equal(answer.proof, 'dispatched')
  assert.deepEqual(w.calls, [
    'may',
    'inspect',
    'may',
    'activate sig_save window_1',
    'may',
    'inspect',
    'may',
    'activate sig_close window_1',
    'inspect'
  ])
})

test('Luma itself or a browser as the app is refused and the window is not touched', async () => {
  for (const application of ['Luma', 'Safari', 'Google Chrome']) {
    const w = world()
    assert.equal(w.task.ready(w.command({application})), 'unsupported')
    const answer = await w.task.perform(w.command({application}), {may: () => ({ok: true})})
    assert.equal(answer.outcome, 'failed')
    assert.deepEqual(w.calls, [])
  }
})

test('An app task of another kind is refused with unsupported', () => {
  const w = world()
  assert.equal(w.task.ready(w.command({}, 'desktop.inspect')), 'unsupported')
  assert.equal(w.task.ready(w.command()), null)
})

test('An app task without steps is refused with invalid_input', () => {
  const w = world()
  assert.equal(w.task.ready(w.command({steps: []})), 'invalid_input')
  assert.equal(w.task.ready(w.command({steps: undefined})), 'invalid_input')
})

test('Nothing is pressed when Luma has come to the front', async () => {
  for (const front of [{application: 'Luma'}, {bundle: 'local.luma.app'}]) {
    const w = world({onInspect: (_, window) => Object.assign(window, front)})
    assert.equal((await w.run()).outcome, 'failed')
    assert.deepEqual(w.presses(), [])
  }
})

test('Nothing is pressed when the app or its window has changed', async () => {
  const other = world({onInspect: (_, window) => (window.application = 'Paint')})
  assert.equal((await other.run()).outcome, 'failed')
  assert.deepEqual(other.presses(), [])
  // Another window at the second look: only the first step was pressed.
  const moved = world({onInspect: (count, window) => count === 2 && (window.scope = 'window_2')})
  assert.equal((await moved.run()).outcome, 'failed')
  assert.deepEqual(moved.presses(), ['activate sig_save window_1'])
})

test('Nothing is pressed when the control is missing or there twice', async () => {
  for (const controls of [[close], [save, save, close]]) {
    const w = world({onInspect: (_, window) => (window.controls = controls)})
    assert.equal((await w.run()).outcome, 'failed')
    assert.deepEqual(w.presses(), [])
  }
})

test('Nothing is pressed after a no that comes between the look and the press', async () => {
  const w = world({noFrom: 2})
  assert.equal((await w.run()).outcome, 'stopped')
  assert.deepEqual(w.calls, ['may', 'inspect', 'may'])
})

test('A look at the window that fails ends the app task as failed', async () => {
  const rejects = world({
    onInspect: () => {
      throw new Error('helper gone')
    }
  })
  assert.equal((await rejects.run()).outcome, 'failed')
  assert.deepEqual(rejects.presses(), [])
  const says = world({onInspect: (_, window) => (window.ok = false)})
  assert.equal((await says.run()).outcome, 'failed')
  assert.deepEqual(says.presses(), [])
})

test('A press that is not confirmed is unknown and not sent again', async () => {
  for (const press of [() => ({ok: false}), () => Promise.reject(new Error('lost'))]) {
    const w = world({press})
    // perform throws, which the executor answers as unknown_outcome.
    await assert.rejects(w.run())
    assert.deepEqual(w.presses(), ['activate sig_save window_1'])
  }
})

test('An app task that pressed nothing has no proof', async () => {
  const w = world({noFrom: 1})
  const answer = await w.run()
  assert.equal(answer.outcome, 'stopped')
  assert.equal(answer.proof, null)
})
