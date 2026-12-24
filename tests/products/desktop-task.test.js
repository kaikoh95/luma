// App tasks on a shared screen (hub/desktop-task.js), with a scripted model in place of hub.helper and a window
// that answers in memory.
import assert from 'node:assert/strict'
import test from 'node:test'
import {DesktopTask} from '../../hub/desktop-task.js'

const revision = '11111111-1111-4111-8111-111111111111'
const image = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64')

// say(n) is the model's n-th decision. A press selects the one tab of the window.
function world(say) {
  const w = {asked: [], commands: [], checked: false, provider: {enabled: true, runRevision: revision}}
  const session = {
    remote: true,
    sender: 'mac',
    target: 'mac',
    providerRevision: revision,
    active: true,
    agent: true,
    automation: true,
    vision: true,
    frameAt: 1000,
    cancel: new AbortController()
  }
  w.service = {
    session,
    now: () => 1000,
    expire() {},
    attached: () => undefined,
    hub: {
      agentState: () => w.provider,
      helper: async call => {
        w.asked.push(call)
        return {ok: true, value: JSON.stringify(say(w.asked.length, w))}
      }
    },
    dispatch: async (_, command) => {
      w.commands.push(command)
      if (command.op === 'frame') return {ok: true, taskOnly: true, ...(command.vision ? {image} : {})}
      if (command.op === 'activate') {
        w.checked = true
        return {ok: true}
      }
      const tab = {label: 'Week', role: 'tab', checked: w.checked, signature: 'a'.repeat(64)}
      return {ok: true, scope: 'b'.repeat(64), application: 'Calendar', controls: [tab]}
    }
  }
  w.run = async more => {
    const task = new DesktopTask(w.service, session)
    task.handle({op: 'goal', chatId: 'chat-1', text: 'Switch to week view', ...more})
    // A press is followed by the task's own short wait for the window to settle.
    while (task.running) await new Promise(setImmediate)
    return task.status()
  }
  return w
}

const press = {tool: 'activate', input: '{"ref":1}', answer: ''}
const finish = {tool: 'finish', input: '{}', answer: ''}

test('a task runs to its end on the scripted model, with no picture while the switch is off', async () => {
  const w = world(n => (n === 1 ? press : finish))
  const work = await w.run()
  assert.equal(work.stage, 'complete')
  assert.equal(work.steps, 1)
  assert.equal(w.asked.length, 2)
  for (const call of w.asked) {
    assert.equal(call.purpose, 'desktop')
    assert.equal(call.input.image, undefined)
    // The goal and what was read from the window are data, never the instruction.
    assert.equal(call.input.system.includes('Week'), false)
    assert.equal(call.input.user.includes('Week'), true)
  }
  assert.equal(
    w.commands.some(command => command.vision === true),
    false
  )
})

test('with the switch on, the picture goes with the call', async () => {
  const w = world(() => ({tool: 'handoff', input: '{}', answer: ''}))
  await w.run({vision: true})
  assert.equal(w.asked[0].input.image, image)
})

test('another provider revision ends the task before anything is pressed', async () => {
  const w = world((_, at) => {
    at.provider = {enabled: true, runRevision: '22222222-2222-4222-8222-222222222222'}
    return press
  })
  const work = await w.run()
  assert.equal(work.stage, 'failed')
  assert.equal(w.asked.length, 1)
  assert.equal(
    w.commands.some(command => command.op === 'activate'),
    false
  )
})
