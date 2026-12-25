// A workflow that a paired device saves which is not proven the owner's own never gets full access, and no later save
// blesses the words that it left.
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {automationsToday} from '../../hub/automations-today.js'
import {baseId} from '../../hub/coordinator.js'
import {Hub} from '../../hub/core.js'
import {createOwnFull} from '../../hub/engine-levels.js'
import {Goals} from '../../hub/goals.js'
import {hasUnproven, unsure} from '../../hub/step-marks.js'
import {notesWorld} from '../support/notes-world.js'

const desk = 'a11ce000-0000-4000-8000-000000000001'
const link = 'a11ce000-0000-4000-8000-0000000000aa'
const node = (id, kind, y, more = {}) => ({id, kind, x: 0, y, text: '', ...more})
const graph = words => {
  const nodes = [
    node('a', 'human', 0),
    node('b', 'luma', 1),
    node('m', 'machine', 2, {text: 'There', machineId: desk}),
    ...words.map((text, i) => node('s' + i, 'phase', 3 + i, {text, choice: {id: 'claude'}})),
    node('z', 'result', 9)
  ]
  const path = nodes.map(one => one.id)
  return {nodes, edges: path.slice(1).map((to, i) => ({id: 'e' + i, from: path[i], to, label: ''}))}
}

test('a save from a paired link that is not proven own marks its steps, and only what the owner changes is theirs', async t => {
  const notes = await notesWorld(t)
  const dir = mkdtempSync(join(tmpdir(), 'luma-foreign-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  const hub = new Hub(dir, {hostPlatform: 'macos', execute: async () => ({ok: true})})
  const device = (id, platform) => ({id, name: id.slice(-4), platform, accountId: 'owner', capabilities: []})
  hub.data.devices = [device(desk, 'macos'), {...device(link, 'web'), cloudPin: 'pin', expiresAt: '2099-01-01'}]
  hub.data.cloud = {
    machineId: 'm',
    expires: 4_070_908_800_000,
    localWork: {chatIds: [], noteIds: [], workflowIds: [], goalIds: [], scheduleIds: [], reviewed: true}
  }
  for (const one of hub.data.devices) hub.seen.set(one.id, 4_070_908_800_000)
  hub.goalRunner = new Goals(hub, false)
  hub.adapters = {workflows: automationsToday({host: notes.host, clock: notes.clock})}
  const stored = () => notes.host.view.rows('automations').find(row => row.title === 'Tidy')
  const save = (from, words) => {
    const was = hub.adapters.workflows.rows(hub, 'workflows', from).find(row => row.name === 'Tidy')
    const known = was && {id: was.id, version: was.version}
    return hub.goalRunner.handle({op: 'saveWorkflow', name: 'Tidy', prompt: '', graph: graph(words), ...known}, from)
  }
  await save(link, ['one', 'two'])
  assert.deepEqual(stored().stepMarks.s0, {writer: 'unproven', full: false})
  assert.equal(hasUnproven(stored()), true)
  await save(baseId, ['one', 'changed'])
  assert.deepEqual([stored().stepMarks.s0.writer, stored().stepMarks.s1], ['unproven', {writer: 'owner', full: true}])
  assert.equal(unsure(stored()), false)
  // A row from before saves said where they came from says nothing of its device.
  assert.equal(unsure({...stored(), vouched: undefined}), true)
})

test('a row from before is the owner’s own, except while an old link is paired; a link’s run and a missing row never', () => {
  const rows = {old: {body: {}, stepMarks: {s0: {writer: 'owner', full: true}}}}
  const view = {row: (_, id) => rows[id], run: () => undefined, operation: () => undefined}
  let old = true
  const own = createOwnFull({catalogue: {routes: () => []}, proven: id => id === 'phone', oldLinks: () => old})
  const by = id => ({kind: 'device', id, origin: 'none', account: {standing: 'owner'}})
  assert.deepEqual(
    [own.mine(view, {requester: by('phone')}), own.stranger(view, {requester: by('phone')})],
    [true, false]
  )
  assert.deepEqual([own.mine(view, {requester: by(link)}), own.stranger(view, {requester: by(link)})], [false, true])
  // Read at each start: with the old link gone the row counts again.
  assert.deepEqual([own.mine(view, {requester: by('phone'), automation: 'old'}), own.unknown(rows.old)], [false, true])
  old = false
  assert.deepEqual([own.mine(view, {requester: by('phone'), automation: 'old'}), own.unknown(rows.old)], [true, false])
  assert.equal(own.mine(view, {requester: by('phone'), automation: 'gone'}), false)
})
