// The machine end of a paired route (hub/model-paired.js): several calls in work at once.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createPairedMachine} from '../../hub/model-paired.js'

const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']

test('each of the calls in work is named by a poll in its turn, so that no lease runs out', async t => {
  const hub = {
    providerLink: {
      think: () => new Promise(() => {}),
      rows: () => ({revision: 'a'.repeat(24), routes: []}),
      state: () => ({on: true})
    }
  }
  const sent = [],
    active = []
  const link = {
    info: {id: 'mac-2', hostGoals: true},
    async call(_path, data) {
      sent.push(data)
      const next = ids[active.length]
      if (next) active.push(next)
      return {active: [...active], ...(next && {task: {id: next, thinkV1: {v: 1, call: next}}})}
    }
  }
  const state = {
    self: 'mac-2',
    account: {id: 'owner', role: 'owner'},
    devices: [{id: 'mac-2', accountId: 'owner', platform: 'macos'}]
  }
  const machine = createPairedMachine(hub, () => {})
  t.after(() => machine.disconnect())
  for (let n = 0; n < 6; n++) await machine.poll(link, state)
  const named = sent.slice(2).map(data => data.update.id)
  assert.deepEqual([...new Set(named)].sort(), ids)
})
