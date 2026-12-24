// Contract 6.3: the old jobs and usage are gone, and a hub writes none of their keys into luma.json again.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {baseId} from '../../hub/coordinator.js'
import {Hub} from '../../hub/core.js'
import {tempFolder} from '../support/temp.js'

test('a hub writes no list of goals, schedules or usage into luma.json, and still answers with the rows', t => {
  const hub = new Hub(tempFolder(t), {hostPlatform: 'macos'})
  const rows = {goals: [{id: 'g1', owner: baseId}], schedules: [{id: 's1', owner: baseId}]}
  hub.adapters = {workflows: {offline: false, rows: (_hub, kind) => rows[kind] ?? []}}

  const state = hub.state(baseId)
  assert.deepEqual(state.goals, rows.goals)
  assert.deepEqual(state.schedules, rows.schedules)

  hub.save()
  const kept = JSON.parse(readFileSync(hub.file, 'utf8'))
  for (const key of ['goals', 'schedules', 'usage']) assert.equal(key in kept, false, key)
})
