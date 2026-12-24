// The choice that each level holds for one call (Contract E, levels). The settings are synthetic.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {levels} from '../../hub/engine-levels.js'

const pin = id => ({route: id, revision: 'r1', effort: null, mode: null})
const view = settings => ({setting: name => settings[name]})
const call = x => ({
  action: 'luma.ask',
  chat: 'chat_1',
  automation: null,
  machine: 'm-1',
  purpose: 'reasoning-only',
  ...x
})

test('A workflow step uses the choice of its workflow and not that of the chat', () => {
  const chat = {'route.chat.chat_1': pin('of-chat')}
  const both = view({...chat, 'route.automation.auto_1': pin('of-workflow')})
  const step = call({automation: 'auto_1'})
  assert.deepEqual(levels(both, step).saved, pin('of-workflow'))
  assert.equal(levels(view(chat), step).saved, null)
})

test('Outside a workflow the saved choice is that of the chat', () => {
  const both = view({'route.chat.chat_1': pin('of-chat'), 'route.automation.auto_1': pin('of-workflow')})
  assert.deepEqual(levels(both, call()).saved, pin('of-chat'))
})

test('The feature, role and machine choices are read for this action, purpose and machine', () => {
  const settings = view({
    'route.feature.luma.ask': pin('feature'),
    'route.feature.other.action': pin('wrong'),
    'route.role.reasoning-only': pin('role'),
    'route.role.machine-run': pin('wrong'),
    'route.machine.m-1': pin('machine'),
    'route.machine.m-2': pin('wrong')
  })
  assert.deepEqual(levels(settings, call()), {
    saved: null,
    feature: pin('feature'),
    role: pin('role'),
    machineOverride: pin('machine')
  })
})

test('A stored choice of another form counts as no choice', () => {
  const settings = view({
    'route.chat.chat_1': 'some-route',
    'route.feature.luma.ask': {route: 'a', effort: null, mode: null},
    'route.role.reasoning-only': {machine: 'm-1', model: null, effort: null, mode: null},
    'route.machine.m-1': {...pin('a'), effort: 3}
  })
  assert.deepEqual(levels(settings, call()), {saved: null, feature: null, role: null, machineOverride: null})
})
