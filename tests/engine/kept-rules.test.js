import {test} from 'node:test'
import assert from 'node:assert/strict'
import {checkedAttachments, redact, safeArtifactName} from '../../hub/agent-tools.js'
import {baseId} from '../../hub/coordinator.js'
import {Hub} from '../../hub/core.js'
import {tempFolder} from '../support/temp.js'

test('the masking and the credential rule refuse their written cases after the move', () => {
  assert.equal(redact('Authorization: Bearer abcdefghijklmnop'), 'Authorization: Bearer [redacted]')
  assert.equal(safeArtifactName('sk-abcdefghijklmnop.txt'), undefined)
  assert.equal(safeArtifactName('notes.txt'), 'notes.txt')
  assert.throws(() => checkedAttachments([{name: '../a.txt', text: 'x', sha256: 'x'}]))
})

test('a paired computer polls its work, only the owner does, and every other call of the old runtime is gone', t => {
  const hub = new Hub(tempFolder(t), {hostPlatform: 'macos'})
  hub.pairedMachines = {poll: self => ({polled: self})}
  assert.throws(() => hub.agentRequest('nobody', {op: 'machinePoll'}))
  assert.deepEqual(hub.agentRequest(baseId, {op: 'machinePoll'}), {polled: baseId})
  assert.throws(() => hub.agentRequest(baseId, {op: 'describe'}), {status: 409, code: 'update_needed'})
})

test('the revision of app tasks follows the provider chosen for them, and that of chat does not', t => {
  const hub = new Hub(tempFolder(t), {hostPlatform: 'macos'})
  const chosen = {'luma.ask': 'a', 'desktop.task': 'b'}
  hub.providerLink = {
    state: () => ({on: true}),
    routed: action => ({name: chosen[action], external: false, choice: [chosen[action]]})
  }
  const revision = action => hub.agentState(baseId, action).runRevision
  const [chat, app] = [revision('luma.ask'), revision('desktop.task')]
  chosen['desktop.task'] = 'c'
  assert.equal(revision('luma.ask'), chat)
  assert.notEqual(revision('desktop.task'), app)
})
