// Whether there is AI, as the pages and the apps read it: from the route of Luma intelligence, never from the profile.
import assert from 'node:assert/strict'
import test from 'node:test'
import {baseId} from '../../hub/coordinator.js'
import {Hub} from '../../hub/core.js'
import {localModels} from '../../hub/intelligence.js'
import {tempFolder} from '../support/temp.js'

test('canThink is true with a chosen route and nothing in the profile, and a member is asked for a member route', async t => {
  const hub = new Hub(tempFolder(t), {hostPlatform: 'macos'})
  const asked = []
  hub.providerLink = {
    state: () => ({on: true}),
    routed: (action, member) => {
      asked.push([action, member])
      return member ? null : {name: 'Anthropic · made-up', provider: 'anthropic', model: 'made-up', external: true}
    }
  }
  assert.equal(hub.data.profile.intelligence, undefined)
  assert.equal(hub.state(baseId).canThink, true)
  assert.deepEqual(hub.intelligence(baseId), {
    enabled: true,
    provider: 'anthropic',
    model: 'made-up',
    name: 'Anthropic · made-up',
    local: false
  })

  hub.data.accounts.push({id: 'member-1', name: 'Member', role: 'member'})
  hub.data.devices.push({id: 'their-phone', accountId: 'member-1', platform: 'ios'})
  assert.equal(hub.hasAI('their-phone'), false)
  assert.deepEqual(asked.at(-1), ['luma.ask', 'member-1'])

  // The form that saves an API key opens, and answers with the same state.
  const form = localModels(hub, {store: {all: () => ({}), method: 'made-up'}})
  assert.equal((await form.settings({op: 'describe'})).enabled, true)
})
