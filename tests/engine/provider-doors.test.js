import {test} from 'node:test'
import assert from 'node:assert/strict'
import {connectorSettings} from '../../hub/agent-connectors.js'
import {choose} from '../../hub/provider-choices.js'
import {providerDoors} from '../../hub/provider-doors.js'
import {machine, route} from '../support/gate.js'

// A made-up catalogue with one route of each of three providers, and a view that holds the stored consents.
async function listed(consents) {
  const route = provider => ({
    provider,
    found: 'yes',
    ready: 'yes',
    allowed: 'no',
    available: 'yes',
    reason: null,
    holds: ['reasoning-only'],
    permissions: ['default']
  })
  const catalogue = {
    list: () => ['m1'],
    machine: () => ({name: 'Desk Mac', platform: 'macos', online: true, hosts: true, shared: false, seenAt: 0}),
    routes: () => ['openai', 'anthropic', 'xai'].map(route),
    bound: (machine, provider) => `bound_${machine}_${provider}`
  }
  const view = {setting: name => consents[name] ?? null, text: () => null}
  const doors = providerDoors({catalogue, usage: null, limits: null, connections: () => []})
  return doors['providers.list'].run({
    requester: {kind: 'coordinator', account: {standing: 'owner'}},
    input: {},
    view,
    host: {machine: 'm1'},
    channel: {via: 'app'}
  })
}

test('providers.list says whether a consent stands, has changed or was never given, and no name or to of it', async () => {
  const found = await listed({
    'providers.consent.m1.openai': {at: 1, name: 'Stored label', to: 'bound_m1_openai'},
    'providers.consent.m1.anthropic': {at: 1, name: 'Stored label', to: 'bound_of_before'}
  })
  const providers = found.machines[0].providers
  assert.deepEqual(
    providers.map(p => [p.provider, p.consent]),
    [
      ['openai', 'stands'],
      ['anthropic', 'changed'],
      ['xai', null]
    ]
  )
  assert.doesNotMatch(JSON.stringify(found), /Stored label|bound_of_before/)
})

// A made-up local server with one read-only tool, spoken to through the fetcher alone.
function served() {
  const tool = {
    name: 'lookup',
    description: 'Looks one up',
    annotations: {readOnlyHint: true},
    inputSchema: {type: 'object', properties: {}}
  }
  const data = {agentConnectors: [{id: 'srv', name: 'Desk', endpoint: 'http://127.0.0.1:4000/mcp'}]}
  const fetcher = async (url, options) => {
    const {id, method} = options.body ? JSON.parse(options.body) : {}
    if (id === undefined) return new Response(null, {status: 202})
    const result =
      method === 'initialize' ? {protocolVersion: '2025-11-25', capabilities: {tools: {}}} : {tools: [tool]}
    return Response.json({jsonrpc: '2.0', id, result})
  }
  const servers = connectorSettings({hub: () => ({data, save() {}}), fetcher})
  const doors = providerDoors({catalogue: null, usage: null, limits: null, connections: () => [], servers})
  const call = (entry, input, {kind = 'coordinator', via = 'app', standing = 'owner'} = {}) =>
    doors[entry].run({requester: {kind, account: {standing}}, channel: {via}, input})
  return {tool, data, call}
}

test('a server is added and removed in the app by the owner and by nobody else', async () => {
  const at = served()
  const add = {name: 'Other', endpoint: 'http://127.0.0.1:4001/mcp', consent: true}
  const others = [
    {kind: 'web', via: 'portal'},
    {kind: 'device', via: 'device'},
    {kind: 'connection', via: 'paired'},
    {kind: 'run'},
    {standing: 'member'}
  ]
  for (const who of others) {
    await assert.rejects(async () => at.call('providers.connector.add', add, who), {code: 'not_owner'})
    await assert.rejects(async () => at.call('providers.connector.remove', {id: 'srv'}, who), {code: 'not_owner'})
  }
  assert.equal(at.data.agentConnectors.length, 1)
  await at.call('providers.connector.add', add)
  await at.call('providers.connector.remove', {id: 'srv'})
  assert.deepEqual(
    at.data.agentConnectors.map(entry => entry.name),
    ['Other']
  )
})

test('a tool whose description changed is not allowed until the owner says yes again', async () => {
  const at = served()
  const portal = {kind: 'web', via: 'portal'}
  const [before] = (await at.call('providers.connector.tools', {id: 'srv'}, portal)).tools
  await at.call('providers.connector.allow', {id: 'srv', tools: [before.id]}, portal)
  assert.deepEqual(at.data.agentConnectors[0].tools, [before.id])
  at.tool.description = 'Looks one up and more'
  const [after] = (await at.call('providers.connector.tools', {id: 'srv'})).tools
  assert.equal(after.allowed, false)
  assert.notEqual(after.id, before.id)
  await assert.rejects(async () => at.call('providers.connector.allow', {id: 'srv', tools: [before.id]}), {
    code: 'not_offered'
  })
})

test('providers.check asks the AI for the owner alone and hands on no word of the reply', async () => {
  let asked = 0
  const probe = () => ({ok: true, value: 'a reply', usage: {}, asked: asked++})
  const door = providerDoors({catalogue: null, usage: null, limits: null, connections: () => [], probe})[
    'providers.check'
  ]
  const from = requester => door.run({requester, input: {}, channel: {via: 'app'}})
  await assert.rejects(from({kind: 'connection', account: {standing: 'owner'}}), {code: 'not_owner'})
  await assert.rejects(from({kind: 'web', account: {standing: 'member'}}), {code: 'not_owner'})
  assert.equal(asked, 0)
  assert.deepEqual(await from({kind: 'coordinator', account: {standing: 'owner'}}), {ok: true})
})

test('a new default writes no mode into a pin, and taking full back clears it from the pins that hold it', () => {
  const claude = route({provider: 'claude', type: 'cli', permissions: ['default', 'plan', 'bypassPermissions']})
  const settings = {}
  let index = null
  const view = {setting: name => settings[name] ?? null, text: () => index}
  const write = (name, value) => {
    const made = choose(view, {name, value}, {routes: [claude], bound: () => 'to', now: 1})
    assert.ok(made.ok, made.code)
    index = made.changes[0]?.value ?? index
    for (const entry of made.entries) settings[entry.name] = entry.value
  }
  const program = (mode, more = {}) => ({model: null, effort: null, modes: mode ? {default: mode} : {}, ...more})
  const pin = (mode, more = {}) => ({machine, provider: 'claude', model: null, effort: null, mode, ...more})
  settings['providers.consent.' + machine + '.claude'] = {to: 'to'}
  write('providers.program.' + machine + '.claude', program('plan'))
  write('route.chat.follows', pin(null))
  write('route.chat.plans', pin('plan'))
  write('route.chat.full', pin('bypassPermissions', {confirmed: true}))
  write('providers.program.' + machine + '.claude', program('bypassPermissions', {confirmed: true}))
  assert.deepEqual([settings['route.chat.follows'].mode, settings['route.chat.plans'].mode], [null, 'plan'])
  write('providers.program.' + machine + '.claude', program(null))
  assert.deepEqual(settings['route.chat.full'], pin(null))
  assert.equal(settings['route.chat.plans'].mode, 'plan')
})

test('a member sees the AI of ticked machines alone and chooses it for an own chat alone', async () => {
  const catalogue = {
    list: () => ['m1', 'm2'],
    machine: id => ({name: id, platform: 'macos', online: true, hosts: true, shared: false, seenAt: 0}),
    routes: () => [],
    bound: () => 'to'
  }
  const view = {
    setting: () => null,
    text: () => null,
    row: (table, id) => (id === 'chat_theirs' ? {account: 'sam'} : id === 'chat_owner' ? {account: 'me'} : null),
    chat: () => null,
    run: () => undefined
  }
  const doors = providerDoors({catalogue, usage: null, limits: null, connections: () => []})
  const host = {machine: 'm1', parts: {access: {models: () => ({hosts: new Set(['m2']), local: null})}}}
  const asked = {requester: {kind: 'web', account: {id: 'sam', standing: 'member'}}, host, view}

  const found = await doors['providers.list'].run({...asked, input: {}, channel: {via: 'portal'}})
  assert.deepEqual(
    found.machines.map(one => one.id),
    ['m2']
  )
  assert.deepEqual([found.connections, found.servers, found.choices], [[], [], []])
  await assert.rejects(async () => doors['providers.models'].run({...asked, input: {machine: 'm1', provider: 'x'}}), {
    code: 'not_found'
  })

  const choose = async (name, value) =>
    (await doors['providers.choose'].run({...asked, input: {name, value}})).write(view)
  const lent = {machine: 'm2'}
  for (const [name, value] of [
    ['providers.on', false],
    ['route.role.thinking', lent],
    ['route.chat.chat_owner', lent],
    ['route.chat.chat_theirs', {machine: 'm1'}]
  ])
    assert.deepEqual(await choose(name, value), {ok: false, code: 'not_found'})
})
