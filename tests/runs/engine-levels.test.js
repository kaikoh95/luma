// The choice that each level holds for one call (Contract E, levels). The settings are synthetic.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {levels, ownChoice, ownMode} from '../../hub/engine-levels.js'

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

test("ownMode takes this program's first chosen mode, then its default on the computer, and 'default' ends it", () => {
  const of = (provider, mode, machine = 'm-1') => ({machine, provider, model: null, effort: null, mode})
  const program = {'providers.program.m-1.claude': {model: null, effort: null, modes: {default: 'auto', chat: 'plan'}}}
  const ask = settings =>
    ownMode(view(settings), {machine: 'm-1', provider: 'claude', chat: 'chat_1', action: 'luma.ask'})
  // A pin of another program or with no mode is passed over.
  const passed = {'route.chat.chat_1': of('claude', null), 'route.role.reasoning-only': of('codex', 'automatic')}
  assert.equal(ask({...passed, ...program}), 'plan')
  assert.equal(ask(passed), null)
  assert.equal(ask({...passed, ...program, 'route.role.reasoning-only': of('claude', 'acceptEdits')}), 'acceptEdits')
  // A pin of another computer counts for nothing, so this computer's default holds.
  assert.equal(ask({'route.chat.chat_1': of('claude', 'bypassPermissions', 'm-2'), ...program}), 'plan')
  assert.equal(ask({'route.chat.chat_1': of('claude', 'default'), ...program}), 'default')
})

test("The role's pin of one purpose decides nothing for the other", () => {
  const of = mode => ({machine: 'm-1', provider: 'claude', model: null, effort: null, mode, confirmed: true})
  const settings = {
    'route.role.machine-run': of('bypassPermissions'),
    'providers.program.m-1.claude': {model: null, effort: null, modes: {default: 'plan', schedules: 'plan'}}
  }
  const at = {machine: 'm-1', provider: 'claude'}
  assert.equal(ownMode(view(settings), {...at, chat: 'chat_1', action: 'luma.ask'}), 'plan')
  assert.equal(ownMode(view(settings), {...at, action: 'automations.schedule'}), 'plan')
  assert.equal(ownMode(view(settings), {...at, action: 'luma.ask', purpose: 'machine-run'}), 'bypassPermissions')
  const thinking = {'route.role.reasoning-only': of('bypassPermissions')}
  assert.equal(ownMode(view(thinking), {...at, action: 'luma.ask', purpose: 'machine-run'}), null)
})

test('A default in full that nobody pressed for is not used, and a pin in full says whether they did', () => {
  const program = more => ({
    'providers.program.m-1.claude': {model: null, effort: null, modes: {default: 'bypassPermissions'}, ...more}
  })
  const at = {machine: 'm-1', provider: 'claude', chat: 'chat_1', action: 'luma.ask'}
  assert.equal(ownMode(view(program()), at), null)
  assert.equal(ownMode(view(program({confirmed: true})), at), 'bypassPermissions')
  const pin = {machine: 'm-1', provider: 'claude', model: null, effort: null, mode: 'bypassPermissions'}
  assert.deepEqual(ownChoice(view({'route.chat.chat_1': pin}), at), {mode: 'bypassPermissions', confirmed: false})
})
