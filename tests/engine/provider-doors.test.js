import {test} from 'node:test'
import assert from 'node:assert/strict'
import {providerDoors} from '../../hub/provider-doors.js'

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
