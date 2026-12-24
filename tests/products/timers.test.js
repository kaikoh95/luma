// Timers stay in luma.json (Contract 5.18, WHO USES WHAT). Today has no named test for them: this is the one.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {baseId} from '../../hub/coordinator.js'
import {Hub} from '../../hub/core.js'
import {plan} from '../../hub/planner.js'
import {tempFolder} from '../support/temp.js'

// 2026-12-25T00:00:00.000Z
const at = 1_798_156_800_000

test('timers: list, start, change, end and the limit of today, before and after a restart', async t => {
  t.mock.timers.enable({apis: ['Date'], now: at})
  const folder = tempFolder(t)
  const open = () => {
    const hub = new Hub(folder, {hostPlatform: 'macos'})
    // Workflows at v1: the rows of goals and schedules are elsewhere, and the timers are not.
    hub.adapters = {workflows: {offline: false, rows: () => Object.freeze([])}}
    return hub
  }
  const list = hub => hub.state(baseId).timers
  const kept = hub => JSON.parse(readFileSync(hub.file, 'utf8')).timers
  const said = (hub, text) => plan(text, hub.device(baseId), hub.devices())
  const start = async (hub, text) => {
    const {job} = await hub.dispatch(baseId, hub.device(baseId), text, said(hub, text))
    // The owner's yes on this Mac.
    await hub.resolve(baseId, job.id, {status: 'running'})
    assert.equal(job.status, 'done')
    return job.id
  }

  let hub = open()
  assert.deepEqual(list(hub), [])

  const first = await start(hub, 'Set a 5 minute timer')
  assert.deepEqual(list(hub), [{id: first, endsAt: at + 300_000, seconds: 300}])

  // The limit of today: one second to one day.
  assert.equal(said(hub, 'Set a 24 hour timer').value, '86400')
  assert.equal(said(hub, 'Set a 25 hour timer').action, undefined)
  assert.equal(said(hub, 'Set a 0 second timer').action, undefined)

  // Today a timer is not changed in place: another one is started, and the first stays as it is.
  t.mock.timers.tick(60_000)
  const second = await start(hub, 'Set a 10 minute timer')
  const both = [
    {id: second, endsAt: at + 660_000, seconds: 600},
    {id: first, endsAt: at + 300_000, seconds: 300}
  ]
  assert.deepEqual(list(hub), both)
  assert.deepEqual(kept(hub), both)

  hub = open()
  assert.deepEqual(list(hub), both)

  assert.deepEqual(hub.edit({kind: 'timers', id: first}), {ok: true})
  assert.deepEqual(list(hub), [both[0]])
  const third = await start(hub, 'Set a 1 second timer')
  assert.deepEqual(list(hub), [{id: third, endsAt: at + 61_000, seconds: 1}, both[0]])

  hub = open()
  assert.deepEqual(kept(hub), [{id: third, endsAt: at + 61_000, seconds: 1}, both[0]])
  assert.deepEqual(hub.edit({kind: 'timers', id: second}), {ok: true})
  assert.deepEqual(hub.edit({kind: 'timers', id: third}), {ok: true})
  assert.deepEqual(list(hub), [])
  assert.deepEqual(kept(open()), [])
})
